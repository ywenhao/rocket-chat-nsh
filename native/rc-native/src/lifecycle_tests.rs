use super::*;
use serde_json::{Value, json};
use std::future::pending;

// Each new session type needs a quiet, live handle for the idle/close test.
// The close command comes from the same manifest that drives dispatch.
fn open_silent_session(state: &DaemonState, kind: Start) -> (Value, AbortHandle) {
    let id = "quiet".to_owned();
    match kind {
        Start::WsOpen => {
            let (tx, mut rx) = mpsc::channel(1);
            let task = tokio::spawn(async move {
                rx.recv().await;
            });
            let handle = task.abort_handle();
            state
                .websockets
                .lock()
                .unwrap()
                .insert(id.clone(), tls::WsHandle { tx, task });
            (json!({ "id": id }), handle)
        }
        Start::RtcCreate => {
            let (cmd_tx, mut rx) = mpsc::unbounded_channel();
            let task = tokio::spawn(async move {
                rx.recv().await;
            });
            let handle = task.abort_handle();
            state
                .peers
                .lock()
                .unwrap()
                .insert(id.clone(), media::PeerHandle { cmd_tx, task });
            (json!({ "sessionId": id }), handle)
        }
        Start::LivekitJoin => {
            let (cmd_tx, mut rx) = mpsc::unbounded_channel();
            let task = tokio::spawn(async move {
                rx.recv().await;
            });
            let handle = task.abort_handle();
            state
                .livekits
                .lock()
                .unwrap()
                .insert(id.clone(), livekit::LiveKitHandle { cmd_tx, task });
            (json!({ "sessionId": id }), handle)
        }
    }
}

#[tokio::test]
async fn every_session_blocks_idle_until_its_declared_close_command() {
    let manifest: HashMap<String, Value> =
        serde_json::from_str(include_str!("../../../src/nativeCommands.json")).unwrap();
    let mut tested = 0;
    for (name, lifecycle) in manifest {
        let Command::Start(kind) = Command::parse(&name).unwrap() else {
            continue;
        };
        let state = Arc::new(DaemonState::default());
        let mut requests = Requests::default();
        let (params, handle) = open_silent_session(&state, kind);
        assert!(
            !state.is_idle(&mut requests),
            "{name} allowed premature exit"
        );

        let cmd = lifecycle["until"].as_str().unwrap().to_owned();
        let (tx, mut rx) = mpsc::unbounded_channel();
        handle_command(
            Command::parse(&cmd).unwrap(),
            RpcRequest {
                id: None,
                cmd,
                params,
            },
            state.clone(),
            tx,
        )
        .await;
        assert_eq!(rx.recv().await.unwrap()["ok"], true);
        assert!(
            state.is_idle(&mut requests),
            "{name} survived its close command"
        );
        assert!(handle.is_finished(), "{name} left a detached task");
        tested += 1;
    }
    assert_eq!(tested, Start::ALL.len());
}

#[tokio::test]
async fn shutdown_joins_all_session_types_even_if_several_are_active() {
    let state = DaemonState::default();
    let mut requests = Requests::default();
    let handles: Vec<_> = Start::ALL
        .iter()
        .map(|&kind| open_silent_session(&state, kind).1)
        .collect();
    assert!(!state.is_idle(&mut requests));
    state.shutdown_all().await;
    assert!(handles.iter().all(AbortHandle::is_finished));
    assert!(state.is_idle(&mut requests));
}

#[tokio::test]
async fn completed_native_tasks_are_reaped_even_without_a_close_event() {
    let state = DaemonState::default();
    let mut requests = Requests::default();
    let (tx, _) = mpsc::channel(1);
    let task = tokio::spawn(async {});
    while !task.is_finished() {
        tokio::task::yield_now().await;
    }
    state
        .websockets
        .lock()
        .unwrap()
        .insert("gone".into(), tls::WsHandle { tx, task });
    assert!(state.is_idle(&mut requests));
    assert!(state.websockets.lock().unwrap().is_empty());
}

#[tokio::test]
async fn cancellation_and_id_reuse_do_not_hide_other_pending_work() {
    let state = DaemonState::default();
    let mut requests = Requests::default();
    let (done, wait) = oneshot::channel::<()>();
    requests.spawn(None, async move {
        let _ = wait.await;
    });
    requests.spawn(Some("same".into()), async {});
    requests.spawn(Some("same".into()), pending());
    tokio::task::yield_now().await;
    assert!(!state.is_idle(&mut requests));
    assert!(requests.by_id.contains_key("same"));
    requests.cancel("same");
    tokio::task::yield_now().await;
    assert!(!state.is_idle(&mut requests));
    done.send(()).unwrap();
    tokio::time::timeout(Duration::from_secs(2), async {
        while !state.is_idle(&mut requests) {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert!(requests.by_id.is_empty());
}
