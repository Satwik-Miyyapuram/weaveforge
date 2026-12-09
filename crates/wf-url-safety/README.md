# wf-url-safety

Pure checks for outbound fetches, from [WeaveForge](https://github.com/Satwik-Miyyapuram/weaveforge):
is this URL safe to fetch from a server?

- `check_url_shape` checks an already-parsed URL: allowed protocols and ports,
  no credentials, no local host names, no private or reserved IP addresses.
- `is_ip_address`, `is_public_address` and `expand_ipv6` classify addresses.
- `DEFAULT_FETCH_LIMITS` (an `OutboundFetchLimits`) caps redirects, body size and time.

It does no I/O and no DNS. Parse the URL yourself (for example with WHATWG
`URL`) and pass its parts in. Check resolved addresses again before connecting.

## Use

```toml
[dependencies]
wf-url-safety = "0.1"
```

The `specta` feature derives `specta::Type` on the public structs so you can
generate TypeScript types for them.

## Develop

```sh
cargo fmt --check
cargo clippy --all-targets --all-features -- -D warnings
cargo test --all-features
```

This repo is a read-only mirror of `crates/wf-url-safety` in [WeaveForge](https://github.com/Satwik-Miyyapuram/weaveforge); send issues and pull requests there.

## License

AGPL-3.0-only. See [LICENSE](LICENSE).
