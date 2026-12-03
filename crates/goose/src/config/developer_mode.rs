//! Skink's Developer mode. While it is off, nothing (the agent's extension
//! manager, a recipe, a scheduled job or a session request) can enable the
//! extensions that reach the shell, files or other apps. Unset means plain
//! goose: nothing is locked.

use crate::agents::extension::ExtensionConfig;
use crate::config::Config;

pub const DEVELOPER_MODE_KEY: &str = "SKINK_DEVELOPER_MODE";

const DEVELOPER_ONLY_EXTENSION_KEYS: [&str; 3] = ["developer", "analyze", "computercontroller"];

pub fn requires_developer_mode(extension: &ExtensionConfig) -> bool {
    DEVELOPER_ONLY_EXTENSION_KEYS.contains(&extension.key().as_str())
}

pub fn is_locked(config: &Config, extension: &ExtensionConfig) -> bool {
    requires_developer_mode(extension)
        && matches!(config.get_param::<bool>(DEVELOPER_MODE_KEY), Ok(false))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::NamedTempFile;

    fn config_with_yaml(yaml: &str) -> (Config, NamedTempFile, NamedTempFile) {
        let config_file = NamedTempFile::new().unwrap();
        let secrets_file = NamedTempFile::new().unwrap();
        std::fs::write(config_file.path(), yaml).unwrap();
        let config =
            Config::new_with_file_secrets(config_file.path(), secrets_file.path()).unwrap();
        (config, config_file, secrets_file)
    }

    fn builtin(name: &str) -> ExtensionConfig {
        ExtensionConfig::Builtin {
            name: name.to_string(),
            description: String::new(),
            display_name: None,
            timeout: None,
            bundled: None,
            available_tools: Vec::new(),
        }
    }

    #[test]
    fn locks_developer_tools_only_when_developer_mode_is_off() {
        let (off, _c, _s) = config_with_yaml("SKINK_DEVELOPER_MODE: false\n");
        let (on, _c2, _s2) = config_with_yaml("SKINK_DEVELOPER_MODE: true\n");
        let (unset, _c3, _s3) = config_with_yaml("{}\n");

        for name in ["developer", "analyze", "computercontroller"] {
            assert!(is_locked(&off, &builtin(name)), "{name} should be locked");
            assert!(!is_locked(&on, &builtin(name)));
            assert!(!is_locked(&unset, &builtin(name)));
        }
        assert!(!is_locked(&off, &builtin("memory")));
    }
}
