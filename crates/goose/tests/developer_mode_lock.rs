use goose::agents::{
    ExtensionConfig, ExtensionError, StateMachineServices, StateMachineServicesConfig,
};
use goose::config::GooseMode;
use goose::session::SessionType;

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

#[tokio::test]
async fn saved_chats_lose_developer_tools_while_developer_mode_is_off() -> anyhow::Result<()> {
    let temp_dir = tempfile::tempdir()?;
    let _env = env_lock::lock_env([
        ("GOOSE_PATH_ROOT", Some(temp_dir.path().to_str().unwrap())),
        ("GOOSE_DISABLE_KEYRING", Some("1")),
        ("SKINK_DEVELOPER_MODE", Some("false")),
    ]);
    let services = StateMachineServices::with_config(StateMachineServicesConfig::cli());
    let session = services
        .session_manager
        .create_session(
            temp_dir.path().to_path_buf(),
            "saved before Developer mode was turned off".to_string(),
            SessionType::Hidden,
            GooseMode::default(),
        )
        .await?;
    let platform = |name: &str| -> anyhow::Result<ExtensionConfig> {
        Ok(serde_json::from_value(serde_json::json!({
            "type": "platform",
            "name": name,
            "description": "",
            "bundled": true,
        }))?)
    };
    let saved = vec![
        platform("developer")?,
        platform("analyze")?,
        platform("todo")?,
    ];
    services
        .session_manager
        .update_enabled_extensions(&session.id, |selected| *selected = saved.clone())
        .await?;

    let served: Vec<String> = services
        .current_tools(&session.id)
        .await?
        .configs()
        .iter()
        .map(|config| config.key())
        .collect();
    assert_eq!(served, vec!["todo".to_string()]);
    Ok(())
}
