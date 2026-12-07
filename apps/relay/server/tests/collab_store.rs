#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    missing_docs,
    unused_results
)]

mod common;

use common::{response, serve};
use wf_relay_server::collab::Permission;
use wf_relay_server::collab::store::{
    DocRow, DocStatus, MemoryStore, NewGrant, NewLinkGrant, PgStore, SharedDocStore, bytea_from_hex,
    bytea_hex,
};

fn doc_row(item_id: &str, owner: &str, state: Vec<u8>) -> DocRow {
    DocRow {
        item_id: item_id.to_owned(),
        owner: owner.to_owned(),
        kind: "canvas".to_owned(),
        project_id: None,
        workspace_id: None,
        epoch: 1,
        format_version: 1,
        state,
        status: DocStatus::Open,
    }
}

fn grant(
    owner: &str,
    scope: &str,
    target: &str,
    grantee: &str,
    permission: Permission,
) -> NewGrant {
    NewGrant {
        owner: owner.to_owned(),
        scope: scope.to_owned(),
        target_id: target.to_owned(),
        grantee_user: grantee.to_owned(),
        permission,
        expires_at: None,
    }
}

#[tokio::test]
async fn seed_insert_conflict_ignored() {
    let store = MemoryStore::new();
    let first = doc_row("item-1", "u1", vec![1]);
    let second = doc_row("item-1", "u2", vec![2]);
    store.seed(&first).await.unwrap();
    store.seed(&second).await.unwrap();
    assert_eq!(store.doc("item-1"), Some(doc_row("item-1", "u1", vec![1])));
}

#[tokio::test]
async fn memory_access_rules() {
    let store = MemoryStore::new();
    let mut row = doc_row("item-1", "owner-1", vec![]);
    row.project_id = Some("proj-1".to_owned());
    store.seed(&row).await.unwrap();

    // The owner has everything.
    assert_eq!(
        store.access("item-1", "owner-1").await.unwrap(),
        Some(Permission::Owner)
    );

    // An item grant to edit.
    let item_grant = store
        .create_grant(&grant(
            "owner-1",
            "item",
            "item-1",
            "u-edit",
            Permission::Edit,
        ))
        .await
        .unwrap();
    assert_eq!(
        store.access("item-1", "u-edit").await.unwrap(),
        Some(Permission::Edit)
    );

    // A project grant to view reaches the item through its project_id.
    store
        .create_grant(&grant(
            "owner-1",
            "project",
            "proj-1",
            "u-view",
            Permission::View,
        ))
        .await
        .unwrap();
    assert_eq!(
        store.access("item-1", "u-view").await.unwrap(),
        Some(Permission::View)
    );

    // A revoked grant gives nothing.
    let revoked = store.revoke_grant("owner-1", &item_grant.id).await.unwrap();
    assert_eq!(revoked, Some("item-1".to_owned()));
    assert_eq!(store.access("item-1", "u-edit").await.unwrap(), None);

    // A grant created by someone who is not the owner gives nothing.
    store
        .create_grant(&grant("u-other", "item", "item-1", "u-x", Permission::Edit))
        .await
        .unwrap();
    assert_eq!(store.access("item-1", "u-x").await.unwrap(), None);

    // With view and edit both live, the stronger one wins.
    store
        .create_grant(&grant(
            "owner-1",
            "item",
            "item-1",
            "u-both",
            Permission::View,
        ))
        .await
        .unwrap();
    store
        .create_grant(&grant(
            "owner-1",
            "project",
            "proj-1",
            "u-both",
            Permission::Edit,
        ))
        .await
        .unwrap();
    assert_eq!(
        store.access("item-1", "u-both").await.unwrap(),
        Some(Permission::Edit)
    );
}

#[tokio::test]
async fn memory_save_state_needs_matching_epoch() {
    let store = MemoryStore::new();
    store.seed(&doc_row("item-1", "u1", vec![1])).await.unwrap();

    // Wrong epoch (row is at 1): an error, nothing written, nothing counted.
    let err = store.save_state("item-1", 2, &[9]).await.unwrap_err();
    assert!(err.contains("no row for item-1 at epoch 2"), "{err}");
    assert_eq!(store.doc("item-1").unwrap().state, vec![1]);
    assert_eq!(store.saves(), 0);

    // Matching epoch: written and counted.
    store.save_state("item-1", 1, &[9]).await.unwrap();
    assert_eq!(store.doc("item-1").unwrap().state, vec![9]);
    assert_eq!(store.saves(), 1);
}

#[tokio::test]
async fn memory_replace_state_bumps_epoch() {
    let store = MemoryStore::new();
    store.seed(&doc_row("item-1", "u1", vec![1])).await.unwrap();

    let epoch = store.replace_state("item-1", "feed", &[7]).await.unwrap();
    assert_eq!(epoch, 2);
    let row = store.doc("item-1").unwrap();
    assert_eq!(row.epoch, 2);
    assert_eq!(row.kind, "feed");
    assert_eq!(row.state, vec![7]);

    // No row: an error.
    assert!(store.replace_state("missing", "feed", &[7]).await.is_err());
}

#[test]
fn bytea_hex_round_trip() {
    assert_eq!(bytea_hex(&[1, 2, 255]), "\\x0102ff");
    assert_eq!(bytea_from_hex("\\x0102ff"), Some(vec![1, 2, 255]));
    assert_eq!(bytea_from_hex(&bytea_hex(&[])), Some(vec![]));
    assert_eq!(bytea_from_hex("\\x0"), None);
    assert_eq!(bytea_from_hex("\\xzz"), None);
    assert_eq!(bytea_from_hex("12"), None);
}

#[tokio::test]
async fn pg_load_parses_row() {
    let body = br#"[{"item_id":"item-1","owner":"u1","kind":"canvas","project_id":"p1","workspace_id":null,"epoch":3,"format_version":1,"state":"\\x0102","status":"closing"}]"#;
    let up = serve(vec![(
        "/rest/v1/shared_docs",
        vec![response(200, &[], body)],
    )])
    .await;
    let client = reqwest::Client::new();
    let data_url = format!("http://127.0.0.1:{}/rest/v1", up.port);
    let store = PgStore::new(client, data_url, "svc".to_owned());

    let row = store.load("item-1").await.unwrap().unwrap();
    assert_eq!(row.item_id, "item-1");
    assert_eq!(row.owner, "u1");
    assert_eq!(row.kind, "canvas");
    assert_eq!(row.project_id, Some("p1".to_owned()));
    assert_eq!(row.workspace_id, None);
    assert_eq!(row.epoch, 3);
    assert_eq!(row.format_version, 1);
    assert_eq!(row.state, vec![1, 2]);
    assert_eq!(row.status, DocStatus::Closing);
}

#[tokio::test]
async fn pg_seed_ignores_duplicates() {
    let up = serve(vec![(
        "/rest/v1/shared_docs",
        vec![response(201, &[], b"")],
    )])
    .await;
    let client = reqwest::Client::new();
    let data_url = format!("http://127.0.0.1:{}/rest/v1", up.port);
    let store = PgStore::new(client, data_url, "svc".to_owned());

    store.seed(&doc_row("item-1", "u1", vec![1])).await.unwrap();

    let seen = up.seen();
    let request = &seen[0];
    assert!(request.target.contains("on_conflict=item_id"));
    assert!(
        request
            .header("prefer")
            .unwrap()
            .contains("resolution=ignore-duplicates")
    );
}

#[tokio::test]
async fn pg_access_calls_rpc() {
    let up = serve(vec![(
        "/rest/v1/rpc/shared_doc_access",
        vec![
            response(200, &[], br#""edit""#),
            response(200, &[], b"null"),
        ],
    )])
    .await;
    let client = reqwest::Client::new();
    let data_url = format!("http://127.0.0.1:{}/rest/v1", up.port);
    let store = PgStore::new(client, data_url, "svc".to_owned());

    assert_eq!(
        store.access("item-1", "u-edit").await.unwrap(),
        Some(Permission::Edit)
    );
    assert_eq!(store.access("item-1", "u-none").await.unwrap(), None);
}

#[tokio::test]
async fn expired_grant_gives_no_access() {
    let store = MemoryStore::new();
    store
        .seed(&doc_row("item-1", "owner-1", vec![]))
        .await
        .unwrap();

    let mut expired = grant("owner-1", "item", "item-1", "u-expired", Permission::Edit);
    expired.expires_at = Some("2001-01-01T00:00:00Z".to_owned());
    store.create_grant(&expired).await.unwrap();

    let mut live = grant("owner-1", "item", "item-1", "u-live", Permission::Edit);
    live.expires_at = Some("2999-01-01T00:00:00Z".to_owned());
    store.create_grant(&live).await.unwrap();

    let forever = grant("owner-1", "item", "item-1", "u-forever", Permission::View);
    store.create_grant(&forever).await.unwrap();

    assert_eq!(store.access("item-1", "u-expired").await.unwrap(), None);
    assert_eq!(
        store.access("item-1", "u-live").await.unwrap(),
        Some(Permission::Edit)
    );
    assert_eq!(
        store.access("item-1", "u-forever").await.unwrap(),
        Some(Permission::View)
    );
}

#[tokio::test]
async fn unparseable_grant_expiry_gives_no_access() {
    let store = MemoryStore::new();
    store
        .seed(&doc_row("item-1", "owner-1", vec![]))
        .await
        .unwrap();

    let mut odd = grant("owner-1", "item", "item-1", "u-odd", Permission::Edit);
    odd.expires_at = Some("next tuesday".to_owned());
    store.create_grant(&odd).await.unwrap();

    assert_eq!(store.access("item-1", "u-odd").await.unwrap(), None);
}

#[tokio::test]
async fn pg_save_state_filters_epoch() {
    // PostgREST answers a PATCH with `return=representation`: the changed rows
    // as a JSON array. One matched row, then none (stale epoch).
    let up = serve(vec![(
        "/rest/v1/shared_docs",
        vec![
            response(200, &[], br#"[{"item_id":"item-1"}]"#),
            response(200, &[], b"[]"),
        ],
    )])
    .await;
    let client = reqwest::Client::new();
    let data_url = format!("http://127.0.0.1:{}/rest/v1", up.port);
    let store = PgStore::new(client, data_url, "svc".to_owned());

    store.save_state("item-1", 4, &[1]).await.unwrap();
    let err = store.save_state("item-1", 4, &[1]).await.unwrap_err();
    assert!(err.contains("no row for item-1 at epoch 4"), "{err}");

    let seen = up.seen();
    assert_eq!(seen.len(), 2);
    assert!(seen[0].target.contains("epoch=eq.4"));
    assert!(seen[1].target.contains("epoch=eq.4"));
    // The matching save sends the state (`\x01` hex) in the PATCH body.
    let body = String::from_utf8_lossy(&seen[0].body);
    assert!(body.contains("x01"), "{body}");
}

#[tokio::test]
async fn memory_received_grants_lists_live_grants_to_recipient() {
    let store = MemoryStore::new();
    store
        .seed(&doc_row("item-1", "owner-1", vec![]))
        .await
        .unwrap();
    let live = store
        .create_grant(&grant(
            "owner-1",
            "item",
            "item-1",
            "u-guest",
            Permission::View,
        ))
        .await
        .unwrap();

    let revoked = store
        .create_grant(&grant(
            "owner-1",
            "item",
            "item-2",
            "u-guest",
            Permission::View,
        ))
        .await
        .unwrap();
    store.revoke_grant("owner-1", &revoked.id).await.unwrap();

    let mut expired = grant("owner-1", "item", "item-3", "u-guest", Permission::View);
    expired.expires_at = Some("2001-01-01T00:00:00Z".to_owned());
    store.create_grant(&expired).await.unwrap();

    store
        .create_grant(&grant(
            "owner-1",
            "item",
            "item-1",
            "u-other",
            Permission::View,
        ))
        .await
        .unwrap();

    let received = store.list_received_grants("u-guest").await.unwrap();
    assert_eq!(received.len(), 1);
    assert_eq!(received[0].id, live.id);
    assert_eq!(received[0].owner, "owner-1");
    assert_eq!(received[0].target_id, "item-1");
}

#[tokio::test]
async fn memory_received_grants_skips_project_scope() {
    let store = MemoryStore::new();
    store
        .seed(&doc_row("item-1", "owner-1", vec![]))
        .await
        .unwrap();
    store
        .create_grant(&grant(
            "owner-1",
            "project",
            "proj-1",
            "u-guest",
            Permission::View,
        ))
        .await
        .unwrap();
    let item = store
        .create_grant(&grant(
            "owner-1",
            "item",
            "item-1",
            "u-guest",
            Permission::View,
        ))
        .await
        .unwrap();

    let received = store.list_received_grants("u-guest").await.unwrap();
    assert_eq!(received.len(), 1);
    assert_eq!(received[0].id, item.id);
    assert_eq!(received[0].scope, "item");
}

#[tokio::test]
async fn memory_received_grants_empty_without_grants() {
    let store = MemoryStore::new();
    assert!(
        store
            .list_received_grants("u-nobody")
            .await
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn memory_received_grants_skips_own_grants() {
    let store = MemoryStore::new();
    store
        .seed(&doc_row("item-1", "owner-1", vec![]))
        .await
        .unwrap();
    store
        .create_grant(&grant(
            "owner-1",
            "item",
            "item-1",
            "owner-1",
            Permission::Edit,
        ))
        .await
        .unwrap();

    assert!(
        store
            .list_received_grants("owner-1")
            .await
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn pg_received_grants_queries_live_grants_for_grantee() {
    let body = br#"[{"id":"6f1c2a3e-4b5d-4e6f-8a7b-9c0d1e2f3a4b","owner":"owner-1","scope":"item","target_id":"item-1","grantee_user":"u-guest","permission":"view","expires_at":null}]"#;
    let up = serve(vec![("/rest/v1/grants", vec![response(200, &[], body)])]).await;
    let client = reqwest::Client::new();
    let data_url = format!("http://127.0.0.1:{}/rest/v1", up.port);
    let store = PgStore::new(client, data_url, "svc".to_owned());

    let received = store.list_received_grants("u-guest").await.unwrap();
    assert_eq!(received.len(), 1);
    assert_eq!(received[0].owner, "owner-1");

    let seen = up.seen();
    let target = &seen[0].target;
    assert!(target.contains("grantee_user=eq.u-guest"));
    assert!(target.contains("revoked_at=is.null"));
    assert!(target.contains("owner=neq.u-guest"));
    assert!(target.contains("scope=eq.item"));
}

#[tokio::test]
async fn pg_create_link_grant_stores_only_the_hash() {
    let body = br#"[{"id":"6f1c2a3e-4b5d-4e6f-8a7b-9c0d1e2f3a4b","owner":"owner-1","scope":"item","target_id":"item-1","grantee_user":null,"link_hash":"abc","permission":"view","expires_at":null,"revoked_at":null}]"#;
    let up = serve(vec![("/rest/v1/grants", vec![response(201, &[], body)])]).await;
    let data_url = format!("http://127.0.0.1:{}/rest/v1", up.port);
    let store = PgStore::new(reqwest::Client::new(), data_url, "svc".to_owned());

    let row = store
        .create_link_grant(&NewLinkGrant {
            owner: "owner-1".to_owned(),
            scope: "item".to_owned(),
            target_id: "item-1".to_owned(),
            link_hash: "abc".to_owned(),
            permission: Permission::View,
            expires_at: None,
        })
        .await
        .unwrap();
    assert_eq!(row.grantee_user, None);
    assert_eq!(row.link_hash.as_deref(), Some("abc"));

    let sent: serde_json::Value = serde_json::from_slice(&up.seen()[0].body).unwrap();
    assert_eq!(sent["link_hash"], "abc");
    assert!(sent.get("grantee_user").is_none());
}

#[tokio::test]
async fn pg_find_link_grant_asks_for_a_live_link_and_skips_a_lapsed_one() {
    let live = br#"[{"id":"6f1c2a3e-4b5d-4e6f-8a7b-9c0d1e2f3a4b","owner":"owner-1","scope":"item","target_id":"item-1","grantee_user":null,"link_hash":"abc","permission":"edit","expires_at":null,"revoked_at":null}]"#;
    let lapsed = br#"[{"id":"6f1c2a3e-4b5d-4e6f-8a7b-9c0d1e2f3a4b","owner":"owner-1","scope":"item","target_id":"item-1","grantee_user":null,"link_hash":"abc","permission":"edit","expires_at":"2000-01-01T00:00:00Z","revoked_at":null}]"#;
    let up = serve(vec![(
        "/rest/v1/grants",
        vec![response(200, &[], live), response(200, &[], lapsed)],
    )])
    .await;
    let data_url = format!("http://127.0.0.1:{}/rest/v1", up.port);
    let store = PgStore::new(reqwest::Client::new(), data_url, "svc".to_owned());

    let found = store.find_link_grant("abc").await.unwrap().unwrap();
    assert_eq!(found.permission, "edit");
    assert_eq!(store.find_link_grant("abc").await.unwrap(), None);

    let target = &up.seen()[0].target;
    assert!(target.contains("link_hash=eq.abc"), "{target}");
    assert!(target.contains("revoked_at=is.null"), "{target}");
}
