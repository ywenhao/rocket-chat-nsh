use std::{collections::BTreeMap, env, fs, path::PathBuf};

use serde_json::Value;

const MANIFEST: &str = "../../src/nativeCommands.json";

// Generate closed enums so a new RPC cannot silently fall through a string match.
fn main() {
    println!("cargo:rerun-if-changed={MANIFEST}");
    let commands: BTreeMap<String, Value> =
        serde_json::from_str(&fs::read_to_string(MANIFEST).unwrap()).unwrap();
    let mut variants = BTreeMap::<&str, Vec<String>>::new();
    let mut arms = String::new();

    for (name, lifecycle) in &commands {
        let kind = match lifecycle.as_str() {
            Some("reply") => "Reply",
            Some("control") => "Control",
            Some("close") => {
                assert!(
                    commands.values().any(|item| item["until"] == name.as_str()),
                    "{name}: no session declares this close command"
                );
                "Close"
            }
            _ => {
                let until = lifecycle["until"].as_str().unwrap_or_default();
                assert!(
                    lifecycle.as_object().is_some_and(|obj| obj.len() == 1)
                        && commands.get(until).is_some_and(|v| v == "close"),
                    "{name}: expected reply, control, close or an until field naming a close command"
                );
                "Start"
            }
        };
        let mut variant = String::new();
        for word in name.split('-') {
            assert!(
                !word.is_empty()
                    && word
                        .bytes()
                        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit()),
                "Invalid RPC name: {name}"
            );
            variant.push_str(&word[..1].to_ascii_uppercase());
            variant.push_str(&word[1..]);
        }
        arms.push_str(&format!(
            "{name:?} => Some(Self::{kind}({kind}::{variant})),\n"
        ));
        variants.entry(kind).or_default().push(variant);
    }

    let mut code = String::new();
    for (kind, names) in variants {
        code.push_str(&format!(
            "#[derive(Debug, Clone, Copy)] enum {kind} {{ {} }}\n",
            names.join(", ")
        ));
        if kind == "Start" {
            code.push_str(&format!(
                "impl Start {{ const ALL: &[Start] = &[Self::{}]; }}\n",
                names.join(", Self::")
            ));
        }
    }
    code.push_str(&format!(
        "impl Command {{ fn parse(name: &str) -> Option<Self> {{ match name {{ {arms} _ => None }} }} }}"
    ));
    fs::write(
        PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("commands.rs"),
        code,
    )
    .unwrap();
}
