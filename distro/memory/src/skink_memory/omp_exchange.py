"""Lossless export and import of a MilaMem store as Open Memory Protocol
objects (OMP v0.6 editors' draft). CLI-only, never an MCP tool.

Export reads MilaMem's raw and canonical stores directly, so it carries
everything recall can't reach: deleted and superseded records, lineage and
the delete requests in the raw log. A Skink delete is an invalidation
(`valid_until`), never an OMP forget, so deleted memories keep their content.

Import never trusts what a bundle claims about itself. Every imported memory
is recalled with `source: "import"`; the object as it arrived is kept under
`skink/omp` so it re-exports unchanged, unknown fields included."""

from __future__ import annotations

import json
import uuid
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from heams_memory_milamem.design.storage_type.canonical_projection import (
    CanonicalMemoryProvenance,
    CanonicalMemoryRecord,
)
from heams_memory_milamem.design.storage_type.raw_records import RawMemoryRecord
from heams_memory_milamem.design.storage_type.repository import (
    load_canonical_store,
    load_raw_store,
    save_canonical_store,
    save_raw_store,
)

from skink_memory.backends import DEFAULT_EMBEDDING, build_memory_system
from skink_memory.provenance import PROVENANCE_META_KEY, import_provenance

PROTOCOL_VERSION = "0.6"
OMP_META_KEY = "skink/omp"
RAW_LOG_META_KEY = "skink/omp_raw"
ORIGIN_FILE = "skink-origin"
TEXT_MEDIA_TYPES = ("text/plain", "text/markdown")
MAX_BODY_CHARS = 4000
STORE_SCHEMA_VERSION = 1


def store_origin(storage_dir: Path) -> str:
    """The OMP `origin` of this store, generated once and kept with it."""
    path = storage_dir / ORIGIN_FILE
    if path.exists():
        return path.read_text(encoding="utf-8").strip()
    storage_dir.mkdir(parents=True, exist_ok=True)
    origin = f"skink:{uuid.uuid4()}"
    path.write_text(origin + "\n", encoding="utf-8")
    return origin


def export_bundle(storage_dir: Path, *, now: datetime | None = None) -> dict[str, Any]:
    exported_at = _iso(now or datetime.now(timezone.utc))
    origin = store_origin(storage_dir)
    raw_store, canonical_store = _load(storage_dir)
    raw_by_id = {record.id: record for record in raw_store.records}

    superseded_ids: dict[str, list[str]] = defaultdict(list)
    for record in canonical_store.records:
        if record.superseded_by:
            superseded_ids[record.superseded_by].append(record.id)

    memories = [
        _export_record(record, raw_by_id.get(record.raw_source_id), superseded_ids[record.id], origin, exported_at)
        for record in canonical_store.records
    ]
    used_raw_ids = {record.raw_source_id for record in canonical_store.records}
    raw_log = [
        record.metadata.get(RAW_LOG_META_KEY) or record.model_dump(mode="json")
        for record in raw_store.records
        if record.id not in used_raw_ids
    ]
    manifest = {
        "protocol_version": PROTOCOL_VERSION,
        "profiles": ["minimal"],
        "origin": origin,
        "exported_at": exported_at,
        "selection": "snapshot",
        "intent": "copy",
        "media_types": sorted({obj["media_type"] for obj in memories}),
        "skink.raw_log": raw_log,
        "skink.pending_consolidation_ids": list(canonical_store.pending_consolidation_ids),
    }
    return {"manifest": manifest, "memories": memories}


def _export_record(
    record: CanonicalMemoryRecord,
    raw: RawMemoryRecord | None,
    superseded_ids: list[str],
    origin: str,
    exported_at: str,
) -> dict[str, Any]:
    imported = record.metadata.get(OMP_META_KEY)
    if imported is not None:
        obj = {**imported["object"], "body": record.content}
        if imported["origin"] != origin:
            obj["origin"] = imported["origin"]
        if record.status == "deleted" and "valid_until" not in obj and not obj.get("tombstone"):
            obj["valid_until"] = _iso_from_timestamp(record.deleted_at)
        return obj

    provenance = record.metadata.get(PROVENANCE_META_KEY) or {}
    obj: dict[str, Any] = {
        "identifier": record.id,
        "protocol_version": PROTOCOL_VERSION,
        "media_type": "text/plain",
        "created_at": provenance.get("at") or exported_at,
        "body": record.content,
    }
    if record.status == "deleted":
        obj["valid_until"] = _iso_from_timestamp(record.deleted_at)
    if superseded_ids:
        obj["links"] = [{"target": target, "rel": "supersedes"} for target in superseded_ids]
    obj["skink.provenance"] = provenance or None
    obj["skink.milamem"] = {
        "canonical": record.model_dump(mode="json", exclude={"content"}),
        "raw": raw.model_dump(mode="json") if raw is not None else None,
    }
    return obj


def import_bundle(
    bundle: dict[str, Any],
    storage_dir: Path,
    *,
    embedding: str = DEFAULT_EMBEDDING,
    now: datetime | None = None,
) -> list[dict[str, Any]]:
    """Imports an OMP bundle into a MilaMem store and returns a receipt: one
    entry per memory with `outcome` accepted, unchanged, conflict, rejected,
    omitted (forgotten upstream) or forgotten."""
    now = now or datetime.now(timezone.utc)
    local_origin = store_origin(storage_dir)
    raw_store, canonical_store = _load(storage_dir)
    importer = _Importer(raw_store, canonical_store, local_origin, now)

    manifest = bundle.get("manifest") or {}
    bundle_origin = manifest.get("origin")
    receipt = [importer.import_object(obj, bundle_origin) for obj in bundle.get("memories", [])]
    importer.apply_supersession()
    importer.import_raw_log(manifest.get("skink.raw_log") or [])

    save_raw_store(str(storage_dir / "raw.json"), raw_store)
    save_canonical_store(str(storage_dir / "canonical.json"), canonical_store)
    for content in importer.forgotten_contents:
        _purge_embedding_cache(storage_dir, content, canonical_store)
    if importer.created:
        _warm_recall(storage_dir, embedding)
    return receipt


class _Importer:
    def __init__(self, raw_store, canonical_store, local_origin: str, now: datetime):
        self.raw_store = raw_store
        self.canonical_store = canonical_store
        self.local_origin = local_origin
        self.now = now
        self.provenance = import_provenance()
        self.created: list[CanonicalMemoryRecord] = []
        self.forgotten_contents: list[str] = []
        self.by_identity: dict[tuple[str, str], int] = {}
        for index, record in enumerate(canonical_store.records):
            self.by_identity[self._identity(record)] = index

    def _identity(self, record: CanonicalMemoryRecord) -> tuple[str, str]:
        imported = record.metadata.get(OMP_META_KEY)
        if imported is None:
            return (self.local_origin, record.id)
        return (imported["origin"], imported["object"]["identifier"])

    def import_object(self, obj: Any, bundle_origin: str | None) -> dict[str, Any]:
        if not isinstance(obj, dict) or not isinstance(obj.get("identifier"), str):
            return {"outcome": "rejected", "reason": "not a memory object with an identifier"}
        origin = obj.get("origin") or bundle_origin
        entry = {"identifier": obj["identifier"], "origin": origin}
        if not isinstance(origin, str):
            return {**entry, "outcome": "rejected", "reason": "no origin in the manifest or the memory"}
        key = (origin, obj["identifier"])
        existing_index = self.by_identity.get(key)

        if obj.get("tombstone") is True:
            return {**entry, **self._import_tombstone(obj, key, existing_index)}

        reason = _unsupported(obj)
        if reason is not None:
            return {**entry, "outcome": "rejected", "reason": reason}
        if existing_index is not None:
            existing = self.canonical_store.records[existing_index]
            if _is_tombstone(existing):
                return {**entry, "outcome": "omitted", "reason": "forgotten at its origin"}
            if existing.content == obj["body"]:
                return {**entry, "outcome": "unchanged", "local_id": existing.id}
            return {**entry, "outcome": "conflict", "reason": "same identity, different content", "local_id": existing.id}

        record = self._create(obj, origin)
        return {**entry, "outcome": "accepted", "local_id": record.id}

    def _import_tombstone(self, obj, key, existing_index) -> dict[str, Any]:
        if key[0] == self.local_origin:
            return {"outcome": "rejected", "reason": "a tombstone can't forget a memory this store made"}
        envelope = self._envelope(obj)
        forgotten_at = _parse_timestamp(obj.get("forgotten_at")) or self.now.timestamp()
        if existing_index is None:
            self._create(obj, key[0], content="", status="deleted", deleted_at=forgotten_at, envelope=envelope)
            return {"outcome": "accepted"}

        existing = self.canonical_store.records[existing_index]
        if existing.content:
            self.forgotten_contents.append(existing.content)
        forgotten = {
            "content": "",
            "status": "deleted",
            "deleted_at": forgotten_at,
            "metadata": {**existing.metadata, OMP_META_KEY: {"origin": key[0], "object": envelope}},
        }
        self.canonical_store.records[existing_index] = existing.model_copy(update=forgotten)
        for index, raw in enumerate(self.raw_store.records):
            if raw.id == existing.raw_source_id or (existing.content and raw.content == existing.content):
                self.raw_store.records[index] = raw.model_copy(update=forgotten)
        return {"outcome": "forgotten", "local_id": existing.id}

    def _envelope(self, obj: dict[str, Any]) -> dict[str, Any]:
        envelope = {k: v for k, v in obj.items() if k not in ("body", "origin")}
        envelope["provenance"] = [
            *(obj.get("provenance") or []),
            {"id": f"skink-memory:{self.local_origin}", "kind": "system", "contribution": "imported", "at": _iso(self.now)},
        ]
        return envelope

    def _create(
        self,
        obj: dict[str, Any],
        origin: str,
        *,
        content: str | None = None,
        status: str | None = None,
        deleted_at: float | None = None,
        envelope: dict[str, Any] | None = None,
    ) -> CanonicalMemoryRecord:
        content = obj["body"] if content is None else content
        if status is None:
            valid_until = _parse_timestamp(obj.get("valid_until"))
            expired = valid_until is not None and valid_until <= self.now.timestamp()
            status, deleted_at = ("deleted", valid_until) if expired else ("active", None)
        metadata = {
            PROVENANCE_META_KEY: self.provenance,
            OMP_META_KEY: {"origin": origin, "object": envelope or self._envelope(obj)},
        }
        taken = {record.id for record in self.canonical_store.records}
        record_id = obj["identifier"] if obj["identifier"] not in taken else f"canonical:{uuid.uuid4().hex}"
        raw_id = uuid.uuid4().hex
        sequence = self._next_sequence()
        self.raw_store.records.append(
            RawMemoryRecord(id=raw_id, content=content, metadata=metadata, sequence=sequence, status=status, deleted_at=deleted_at)
        )
        record = CanonicalMemoryRecord(
            id=record_id,
            raw_source_id=raw_id,
            content=content,
            metadata=metadata,
            sequence=sequence,
            provenance=CanonicalMemoryProvenance(raw_record_id=raw_id),
            status=status,
            deleted_at=deleted_at,
        )
        self.canonical_store.records.append(record)
        self.by_identity[(origin, obj["identifier"])] = len(self.canonical_store.records) - 1
        if content:
            self.created.append(record)
        return record

    def apply_supersession(self) -> None:
        """A `supersedes` link retires its target, but only among memories
        this import created: a bundle can't hide memories already here."""
        created_ids = {record.id for record in self.created}
        for record in self.created:
            imported = record.metadata[OMP_META_KEY]
            for link in imported["object"].get("links") or []:
                if not isinstance(link, dict) or link.get("rel") != "supersedes":
                    continue
                target_key = (link.get("origin") or imported["origin"], link.get("target"))
                index = self.by_identity.get(target_key)
                if index is None:
                    continue
                target = self.canonical_store.records[index]
                if target.id in created_ids and target.status == "active":
                    self.canonical_store.records[index] = target.model_copy(
                        update={"status": "superseded", "superseded_by": record.id}
                    )

    def import_raw_log(self, raw_log: list[Any]) -> None:
        """Delete requests from a Skink bundle's raw log, kept as inert
        records so a later export carries them again."""
        known = {record.id for record in self.raw_store.records}
        for item in raw_log:
            if not isinstance(item, dict) or (item.get("metadata") or {}).get("record_type") != "delete_request":
                continue
            if item.get("id") in known or not isinstance(item.get("content"), str):
                continue
            self.raw_store.records.append(
                RawMemoryRecord(
                    id=item["id"],
                    content=item["content"],
                    metadata={"record_type": "delete_request", RAW_LOG_META_KEY: item},
                    sequence=self._next_sequence(),
                )
            )
            known.add(item["id"])

    def _next_sequence(self) -> int:
        sequences = [r.sequence for r in self.raw_store.records] + [r.sequence for r in self.canonical_store.records]
        return max(sequences, default=0) + 1


def _unsupported(obj: dict[str, Any]) -> str | None:
    media_type = obj.get("media_type")
    if not isinstance(media_type, str) or media_type.split(";")[0].strip() not in TEXT_MEDIA_TYPES:
        return f"media type {media_type!r} isn't supported; Skink recalls text/plain and text/markdown only"
    if not isinstance(obj.get("body"), str):
        return "body isn't a string"
    if len(obj["body"]) > MAX_BODY_CHARS:
        return f"body is {len(obj['body'])} characters; Skink's limit is {MAX_BODY_CHARS}"
    return None


def _is_tombstone(record: CanonicalMemoryRecord) -> bool:
    imported = record.metadata.get(OMP_META_KEY)
    return imported is not None and imported["object"].get("tombstone") is True


def _purge_embedding_cache(storage_dir: Path, content: str, canonical_store) -> None:
    if any(record.content == content for record in canonical_store.records):
        return
    path = storage_dir / "canonical.embeddings.json"
    if not path.exists():
        return
    cache = json.loads(path.read_text(encoding="utf-8"))
    kept = {key: vector for key, vector in cache.items() if json.loads(key).get("content") != content}
    path.write_text(json.dumps(kept), encoding="utf-8")


def _warm_recall(storage_dir: Path, embedding: str) -> None:
    """Embeds the imported memories now, so the first turn's recall doesn't
    pay for them against the 2.5-second deadline."""
    memory = build_memory_system("milamem", storage_dir=storage_dir, llm="none", embedding=embedding)
    memory.recall(query="warm up imported memories", top_k=1)


def _load(storage_dir: Path):
    return (
        load_raw_store(str(storage_dir / "raw.json"), schema_version=STORE_SCHEMA_VERSION),
        load_canonical_store(str(storage_dir / "canonical.json"), schema_version=STORE_SCHEMA_VERSION),
    )


def _iso(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).isoformat()


def _iso_from_timestamp(timestamp: float | None) -> str:
    return _iso(datetime.fromtimestamp(timestamp or 0, timezone.utc))


def _parse_timestamp(value: Any) -> float | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.timestamp()
