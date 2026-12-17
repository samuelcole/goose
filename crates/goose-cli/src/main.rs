use clap::{CommandFactory, Parser};

fn main() -> anyhow::Result<()> {
    goose_cli::entrypoint::run(goose_cli::Cli::parse(), goose_cli::Cli::command)
}
