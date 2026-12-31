//! One new line in a plain text field: what must be the same between the look and the key, and what must show after.
//! Pure, so it is tested on any platform; `uia.rs` reads the field.
#![cfg_attr(not(windows), allow(dead_code))]
use serde_json::Value;

const FACTS: [&str; 7] = ["window", "package", "store", "field", "selected", "lines", "touch"];

/// The field is as it was judged, down to the last touch of a key or the mouse. A fact that is missing
/// or could not be read is a no, also when both looks failed to read it.
pub fn unchanged(judged: &Value, now: &Value) -> bool {
    FACTS.iter().all(|fact| judged.get(fact).is_some_and(|was| !was.is_null() && Some(was) == now.get(fact)))
}

fn is_break(c: char) -> bool {
    matches!(c, '\r' | '\n' | '\u{b}' | '\u{2028}' | '\u{2029}')
}

/// How many lines, a carriage return and a line feed together being one break.
pub fn lines(text: &str) -> usize {
    1 + text.replace("\r\n", "\r").chars().filter(|&c| is_break(c)).count()
}

/// Exactly one line more, and not a letter gained or lost.
pub fn one_line_more(before: &str, after: &str) -> bool {
    lines(after) == lines(before) + 1
        && after.chars().filter(|&c| !is_break(c)).eq(before.chars().filter(|&c| !is_break(c)))
}

#[cfg(test)]
mod tests {
    use super::{lines, one_line_more, unchanged};
    use serde_json::{json, Value};

    fn look() -> Value {
        json!({"window": 7, "package": "p", "store": true, "field": "f", "selected": false, "lines": 2, "touch": 100})
    }

    #[test]
    fn any_change_between_the_look_and_the_key_is_a_no() {
        assert!(unchanged(&look(), &look()));
        for (fact, value) in [
            ("touch", json!(101)),
            ("window", json!(8)),
            ("package", Value::Null),
            ("field", json!("Edit")),
            ("selected", json!(true)),
            ("lines", json!(3)),
        ] {
            let mut now = look();
            now[fact] = value;
            assert!(!unchanged(&look(), &now), "{fact}");
        }
        assert!(!unchanged(&json!({}), &json!({})));
        for fact in super::FACTS {
            let mut unread = look();
            unread[fact] = Value::Null;
            assert!(!unchanged(&unread, &unread), "{fact} unread twice");
        }
    }

    #[test]
    fn only_one_more_line_counts_as_shown() {
        assert_eq!(lines("a\r\nb\rc"), 3);
        assert!(one_line_more("hello", "hello\r"));
        assert!(one_line_more("ab", "a\rb"));
        assert!(!one_line_more("hello", "hello"));
        assert!(!one_line_more("hello", "hello\r\r"));
        assert!(!one_line_more("hello", "hell\r"));
        assert!(!one_line_more("hello", "\r"));
    }
}
