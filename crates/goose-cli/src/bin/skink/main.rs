use anyhow::Result;
use clap::{CommandFactory, FromArgMatches};
use goose_cli::Cli;

#[cfg(all(target_os = "macos", feature = "acp-http", feature = "scheduler"))]
mod service;

fn command() -> clap::Command {
    let command = Cli::command()
        .name("skink")
        .display_name("skink")
        .about("Skink personal agent")
        .mut_subcommand("completion", |cmd| {
            cmd.mut_arg("bin_name", |arg| arg.default_value("skink"))
        });
    #[cfg(all(target_os = "macos", feature = "acp-http", feature = "scheduler"))]
    let command = service::commands(command);
    #[cfg(feature = "update")]
    let command = command.mut_subcommand("update", |cmd| cmd.hide(true));
    command
}

fn main() -> Result<()> {
    let matches = command().get_matches();
    #[cfg(feature = "update")]
    anyhow::ensure!(
        matches.subcommand_name() != Some("update"),
        "The Goose updater cannot install Skink"
    );
    #[cfg(all(target_os = "macos", feature = "acp-http", feature = "scheduler"))]
    if let Some(result) = service::dispatch(&matches) {
        return result;
    }
    goose_cli::entrypoint::run(Cli::from_arg_matches(&matches)?, command)
}
