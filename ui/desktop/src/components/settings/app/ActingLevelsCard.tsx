// How far the agent may act on sites (distro/web-panes.md, "Acting levels").
import { useSyncExternalStore } from 'react';
import { X } from 'lucide-react';
import {
  getActingPrefs,
  setOriginPrefs,
  setOverallPrefs,
  subscribeToLevels,
  type ActingLevel,
} from '../../../acp/siteLevels';
import { defineMessages, useIntl } from '../../../i18n';
import { Button } from '../../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../ui/card';
import { Switch } from '../../ui/switch';
import { useLevelLabel } from '../../WebPane/ActingControls';

const i18n = defineMessages({
  title: { id: 'settings.acting.title', defaultMessage: 'How far your agent may act on sites' },
  description: {
    id: 'settings.acting.description',
    defaultMessage:
      'The most your agent may do on a site. Submitting most forms, clicking near payment or password fields, and anything your agent says may pay, post, send or delete always ask, whatever you choose.',
  },
  ceiling: { id: 'settings.acting.ceiling', defaultMessage: 'Most your agent may do' },
  ask: { id: 'settings.acting.ask', defaultMessage: 'Ask before moving up' },
  askDescription: {
    id: 'settings.acting.askDescription',
    defaultMessage: 'Off lets your agent move up to the most you allow without asking first.',
  },
  sites: { id: 'settings.acting.sites', defaultMessage: 'Sites with their own setting' },
  noSites: {
    id: 'settings.acting.noSites',
    defaultMessage: 'None yet. Set one from the level beside a page.',
  },
  remove: { id: 'settings.acting.remove', defaultMessage: 'Remove' },
});

const LEVELS: ActingLevel[] = [1, 2, 3, 4];
const SELECT =
  'rounded-md border border-border-primary bg-background-primary px-2 py-1 text-sm text-text-primary';

export default function ActingLevelsCard() {
  const intl = useIntl();
  const label = useLevelLabel();
  const prefs = useSyncExternalStore(subscribeToLevels, getActingPrefs);
  const sites = Object.entries(prefs.origins).sort(([a], [b]) => a.localeCompare(b));
  return (
    <Card className="rounded-lg" data-testid="acting-levels-card">
      <CardHeader className="pb-0">
        <CardTitle className="mb-1">{intl.formatMessage(i18n.title)}</CardTitle>
        <CardDescription>{intl.formatMessage(i18n.description)}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 px-4 pt-4">
        <label className="flex items-center justify-between gap-2 text-sm text-text-primary">
          {intl.formatMessage(i18n.ceiling)}
          <select
            className={SELECT}
            value={prefs.ceiling}
            onChange={(event) =>
              setOverallPrefs({
                ceiling: Number(event.target.value) as ActingLevel,
              })
            }
          >
            {LEVELS.map((level) => (
              <option key={level} value={level}>
                {label(level)}
              </option>
            ))}
          </select>
        </label>
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-sm text-text-primary">{intl.formatMessage(i18n.ask)}</div>
            <div className="text-xs text-text-muted">{intl.formatMessage(i18n.askDescription)}</div>
          </div>
          <Switch
            checked={prefs.askBeforeRaising}
            onCheckedChange={(checked) => setOverallPrefs({ askBeforeRaising: checked })}
            variant="mono"
            aria-label={intl.formatMessage(i18n.ask)}
          />
        </div>
        <div>
          <div className="mb-2 text-sm text-text-primary">{intl.formatMessage(i18n.sites)}</div>
          {sites.length === 0 ? (
            <p className="text-sm text-text-muted">{intl.formatMessage(i18n.noSites)}</p>
          ) : (
            <ul className="space-y-2">
              {sites.map(([origin, site]) => (
                <li
                  key={origin}
                  className="flex items-center justify-between gap-2 rounded-md border border-border-primary px-3 py-2"
                >
                  <span className="truncate text-sm text-text-primary">{origin}</span>
                  <div className="flex shrink-0 items-center gap-2">
                    <select
                      className={SELECT}
                      value={site.ceiling}
                      aria-label={origin}
                      onChange={(event) =>
                        setOriginPrefs(origin, {
                          ...site,
                          ceiling: Number(event.target.value) as ActingLevel,
                        })
                      }
                    >
                      {LEVELS.map((level) => (
                        <option key={level} value={level}>
                          {label(level)}
                        </option>
                      ))}
                    </select>
                    <Switch
                      checked={site.askBeforeRaising}
                      onCheckedChange={(checked) =>
                        setOriginPrefs(origin, { ...site, askBeforeRaising: checked })
                      }
                      variant="mono"
                      aria-label={`${intl.formatMessage(i18n.ask)}: ${origin}`}
                    />
                    <Button variant="ghost" size="sm" onClick={() => setOriginPrefs(origin, null)}>
                      <X className="h-4 w-4" />
                      {intl.formatMessage(i18n.remove)}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
