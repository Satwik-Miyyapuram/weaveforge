//! Ported tests for `sync::git_gate`.
//! Cases come from `packages/core/test/workspace/git-gate.test.ts`.

use wf_core::sync::git_gate::{
    GIT_OFF, GitAction, GitVerdict, VaultRepoState, decide_vault_commit,
};

#[test]
fn nothing_is_committed_while_the_setting_is_off() {
    for state in [VaultRepoState::Own, VaultRepoState::None] {
        assert_eq!(
            decide_vault_commit(false, &state),
            GitVerdict::Refused {
                reason: GIT_OFF.to_owned()
            },
            "state {state:?}"
        );
    }
}

#[test]
fn a_folder_that_is_its_own_repository_is_committed_to() {
    assert_eq!(
        decide_vault_commit(true, &VaultRepoState::Own),
        GitVerdict::Allowed(GitAction::Commit)
    );
}

#[test]
fn a_folder_with_no_repository_gets_one() {
    assert_eq!(
        decide_vault_commit(true, &VaultRepoState::None),
        GitVerdict::Allowed(GitAction::Init)
    );
}

#[test]
fn a_folder_inside_someone_elses_repository_is_refused_and_says_whose() {
    let state = VaultRepoState::Enclosing {
        root: "/home/me/thesis".to_owned(),
    };
    let GitVerdict::Refused { reason } = decide_vault_commit(true, &state) else {
        panic!("expected refusal for {state:?}");
    };
    assert!(reason.contains("/home/me/thesis"), "reason was {reason:?}");
}
