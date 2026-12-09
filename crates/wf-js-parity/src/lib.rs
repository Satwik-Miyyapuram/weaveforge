//! JavaScript semantics where Rust's differ, so a Rust port gives the same
//! answers as its TypeScript twin: `Math` rounding and `hypot` ([`js_math`]),
//! `String.length` and the `\s`, `\p{L}`, `\p{N}` classes ([`js_text`]), and
//! regexes whose `\s` matches what JS matches ([`js_regex`]).

pub mod js_math;
pub mod js_regex;
pub mod js_text;
