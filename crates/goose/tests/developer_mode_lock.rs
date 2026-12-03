use goose::agents::{
    ExtensionConfig, ExtensionError, StateMachineServices, StateMachineServicesConfig,
};

#[tokio::test]
async fn developer_tools_cannot_be_enabled_while_developer_mode_is_off() -> anyhow::Result<()> {
    let temp_dir = tempfile::tempdir()?;
    let _env = env_lock::lock_env([
        ("GOOSE_PATH_ROOT", Some(temp_dir.path().to_str().unwrap())),
        ("GOOSE_DISABLE_KEYRING", Some("1")),
        ("SKINK_DEVELOPER_MODE", Some("false")),
    ]);
    let services = StateMachineServices::with_config(StateMachineServicesConfig::cli());

    for name in ["developer", "analyze", "computercontroller"] {
        let extension: ExtensionConfig = serde_json::from_value(serde_json::json!({
            "type": "builtin",
            "name": name,
        }))?;
        let result = services.enable_extension("any-session", extension).await;
        assert!(
            matches!(&result, Err(ExtensionError::ConfigError(message)) if message.contains("Developer mode")),
            "{name}: {result:?}"
        );
    }
    Ok(())
}
