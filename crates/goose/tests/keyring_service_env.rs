use goose::config::base::keyring_service;

#[test]
fn keyring_service_follows_goose_keyring_service() {
    std::env::remove_var("GOOSE_KEYRING_SERVICE");
    assert_eq!(keyring_service(), "goose");

    std::env::set_var("GOOSE_KEYRING_SERVICE", "  ");
    assert_eq!(keyring_service(), "goose");

    std::env::set_var("GOOSE_KEYRING_SERVICE", "Skink");
    assert_eq!(keyring_service(), "Skink");
}
