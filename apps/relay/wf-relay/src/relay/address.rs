//! Which hosts and addresses a relay may fetch from. Ported from packages/core/src/net/url-safety.ts and isPrivateHost in apps/desktop/src/proxy-shared.ts.

use std::net::{Ipv4Addr, Ipv6Addr};
use std::str::FromStr;

/// True when `value` is an IPv4 dotted quad or looks like IPv6 (contains `:`).
/// Loose on purpose, like the TS: a string with a colon that is not IPv6 is then refused by `is_public_address`.
#[must_use]
pub fn is_ip_address(value: &str) -> bool {
    Ipv4Addr::from_str(value).is_ok() || value.contains(':')
}

/// True when the address is one the internet routes to someone else; private, reserved,
/// local, special-purpose and unparseable addresses are all false.
#[must_use]
pub fn is_public_address(address: &str) -> bool {
    if let Ok(v4) = Ipv4Addr::from_str(address) {
        return is_public_v4(v4);
    }
    address.contains(':') && is_public_v6(address)
}

/// True for `localhost`, `*.localhost`, and IP literals that are not public.
/// Lowercases, strips one pair of `[` `]` and one trailing `.` first, like the TS.
#[must_use]
pub fn is_private_host(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    let mut h = lower.as_str();
    if let Some(inner) = h.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
        h = inner;
    }
    h = h.strip_suffix('.').unwrap_or(h);
    h == "localhost" || h.ends_with(".localhost") || (is_ip_address(h) && !is_public_address(h))
}

/// IPv4 rules from `isPublicIpv4`.
fn is_public_v4(addr: Ipv4Addr) -> bool {
    let [a, b, c, _] = addr.octets();
    !(a == 0
        || a == 10
        || a == 127
        || (a == 100 && (64..=127).contains(&b))
        || (a == 169 && b == 254)
        || (a == 172 && (16..=31).contains(&b))
        || (a == 192 && b == 0)
        || (a == 192 && b == 168)
        || (a == 198 && (b == 18 || b == 19))
        || (a == 192 && b == 88 && c == 99)
        || (a == 198 && b == 51 && c == 100)
        || (a == 203 && b == 0 && c == 113)
        || a >= 224)
}

/// IPv6 rules from `isPublicIpv6`. `address` may carry a `%zone` suffix.
fn is_public_v6(address: &str) -> bool {
    let unzoned = address.split('%').next().unwrap_or(address);
    let Ok(addr) = Ipv6Addr::from_str(unzoned) else {
        return false;
    };
    let [g0, g1, g2, g3, g4, g5, g6, g7] = addr.segments();

    // IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible (::a.b.c.d), and IPv4-translated
    // (::ffff:0:a.b.c.d, RFC 2765) forms take the IPv4 rules.
    let v4_mapped_or_compat =
        g0 == 0 && g1 == 0 && g2 == 0 && g3 == 0 && g4 == 0 && (g5 == 0xffff || g5 == 0);
    let v4_translated = g0 == 0 && g1 == 0 && g2 == 0 && g3 == 0 && g4 == 0xffff && g5 == 0;
    if v4_mapped_or_compat || v4_translated {
        if g6 == 0 && g7 == 0 {
            return false;
        }
        if g4 == 0 && g5 == 0 && g6 == 0 && g7 == 1 {
            return false;
        }
        let embedded = Ipv4Addr::from((u32::from(g6) << 16) | u32::from(g7));
        return is_public_v4(embedded);
    }

    // Non-::/96 0000::/8 reserved space (IPv4-mapped/compat/translated already returned above).
    if (g0 & 0xff00) == 0 {
        return false;
    }
    // 100::/64 discard-only (RFC 6666).
    if g0 == 0x0100 && g1 == 0 && g2 == 0 && g3 == 0 {
        return false;
    }
    // 3fff::/20 documentation (RFC 9637).
    if g0 == 0x3fff && (g1 & 0xf000) == 0 {
        return false;
    }
    // 5f00::/16 SRv6 SIDs (RFC 9602).
    if g0 == 0x5f00 {
        return false;
    }
    // fe00::/9 reserved, fe80::/10 link-local, fec0::/10 site-local (all of fe00::/8),
    // fc00::/7 unique local, ff00::/8 multicast.
    if (g0 & 0xff00) == 0xfe00 || (g0 & 0xfe00) == 0xfc00 || (g0 & 0xff00) == 0xff00 {
        return false;
    }
    if g0 == 0x2001 && g1 == 0x0db8 {
        return false;
    }
    // 2001::/23 (IETF protocol assignments), the same /23 as the TS isPublicIpv6.
    if g0 == 0x2001 && (g1 & 0xfe00) == 0 {
        return false;
    }
    g0 != 0x2002
}
