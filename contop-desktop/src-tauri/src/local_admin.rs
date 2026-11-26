//! Pure validation for the loopback-only Away Mode administrative listener.
//! No DNS resolution, forwarded-header trust, TCC calls, or credential access.

use std::net::SocketAddr;

pub(crate) fn health_request_allowed<'a>(
    peer: Option<SocketAddr>,
    headers: impl IntoIterator<Item = (&'a str, &'a str)>,
    health_port: u16,
) -> bool {
    if health_port == 0 || !peer.is_some_and(|peer| peer.ip().is_loopback()) {
        return false;
    }

    let mut host = None;
    let mut origin = None;
    for (name, value) in headers {
        if name.eq_ignore_ascii_case("host") {
            if host.replace(value).is_some() {
                return false;
            }
        } else if name.eq_ignore_ascii_case("origin") && origin.replace(value).is_some() {
            return false;
        }
    }

    // Require the explicit port of THIS listener, not an arbitrary local service.
    let expected_hosts = [
        format!("localhost:{health_port}"),
        format!("127.0.0.1:{health_port}"),
        format!("[::1]:{health_port}"),
    ];
    host.is_some_and(|host| expected_hosts.iter().any(|expected| host.eq_ignore_ascii_case(expected)))
        && origin.map_or(true, local_origin)
}

fn local_origin(origin: &str) -> bool {
    let Some(authority) = origin.strip_prefix("http://").or_else(|| origin.strip_prefix("https://")) else {
        return false;
    };
    // Compare the full authority; reject userinfo, paths, queries, fragments,
    // lists, "null", shortened IPv4, trailing-dot names and encoded hostnames.
    for host in ["localhost", "127.0.0.1", "[::1]"] {
        if authority.eq_ignore_ascii_case(host) {
            return true;
        }
        if let Some((name, port)) = authority.rsplit_once(':') {
            if name.eq_ignore_ascii_case(host)
                && !port.is_empty()
                && port.bytes().all(|byte| byte.is_ascii_digit())
                && port.parse::<u16>().is_ok_and(|value| value != 0 && value.to_string() == port)
            {
                return true;
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    const PORT: u16 = 8766;

    fn allowed(headers: &[(&str, &str)]) -> bool {
        health_request_allowed(Some("127.0.0.1:50123".parse().unwrap()), headers.iter().copied(), PORT)
    }

    #[test]
    fn python_without_origin_and_exact_local_hosts_are_allowed() {
        for host in ["127.0.0.1:8766", "localhost:8766", "LOCALHOST:8766", "[::1]:8766"] {
            assert!(allowed(&[("Host", host)]), "{host}");
        }
        assert!(health_request_allowed(
            Some("[::1]:50123".parse().unwrap()),
            [("Host", "[::1]:8766")],
            PORT,
        ));
    }

    #[test]
    fn socket_peer_must_be_present_and_actually_loopback() {
        for peer in [None, Some("192.168.1.2:50123"), Some("203.0.113.8:50123"), Some("[2001:db8::1]:50123")] {
            assert!(!health_request_allowed(
                peer.map(|peer| peer.parse().unwrap()),
                [("Host", "localhost:8766"), ("X-Forwarded-For", "127.0.0.1"), ("Forwarded", "for=127.0.0.1")],
                PORT,
            ));
        }
    }

    #[test]
    fn rebinding_and_ambiguous_hosts_are_rejected() {
        assert!(!allowed(&[]));
        for host in [
            "evil.example:8766", "localhost.evil.example:8766", "localhost.:8766",
            "127.0.0.1", "localhost", "[::1]", "127.0.0.1:8765", "127.0.0.1:08766",
            "127.1:8766", "2130706433:8766", "0.0.0.0:8766", "[::ffff:127.0.0.1]:8766",
            "localhost:8766,evil.example", "localhost:8766 evil.example", "localhost:8766/",
            "evil.example@localhost:8766", "localhost:8766@evil.example", "http://localhost:8766",
            " localhost:8766", "localhost:8766 ", "localhost:8766\r\n", "",
        ] {
            assert!(!allowed(&[("Host", host)]), "{host:?}");
        }
    }

    #[test]
    fn duplicate_host_is_rejected_even_when_values_are_identical() {
        assert!(!allowed(&[("Host", "localhost:8766"), ("hOsT", "localhost:8766")]));
        assert!(!allowed(&[("Host", "localhost:8766"), ("Host", "evil.example")]));
        assert!(!allowed(&[("Host", "evil.example"), ("Host", "localhost:8766")]));
    }

    #[test]
    fn local_http_origins_are_allowed() {
        for origin in [
            "http://localhost", "https://localhost", "http://localhost:1420",
            "https://LOCALHOST:443", "http://127.0.0.1:8765", "https://127.0.0.1",
            "http://[::1]", "https://[::1]:1420",
        ] {
            assert!(allowed(&[("Host", "localhost:8766"), ("Origin", origin)]), "{origin}");
        }
    }

    #[test]
    fn hostile_null_or_malformed_origins_are_rejected() {
        for origin in [
            "https://evil.example", "http://localhost.evil.example:1420",
            "http://localhost.:1420", "http://127.0.0.1.evil.example", "null", "",
            "http://localhost@evil.example", "http://evil.example@localhost",
            "http://localhost/", "http://localhost?query", "http://localhost#fragment",
            "http://localhost:0", "http://localhost:65536", "http://localhost:-1",
            "http://localhost:+80", "http://localhost:080", "http://localhost:",
            "http://127.1", "http://2130706433", "http://0.0.0.0", "http://[::ffff:127.0.0.1]",
            "file://localhost", "http://%6cocalhost", "http://[::1]:1420/path",
            "http://localhost,https://evil.example", "http://localhost https://evil.example",
            " http://localhost", "http://localhost ", "http://localhost\r\n",
        ] {
            assert!(!allowed(&[("Host", "localhost:8766"), ("Origin", origin)]), "{origin:?}");
        }
    }

    #[test]
    fn duplicate_origin_is_rejected_even_when_values_are_identical() {
        assert!(!allowed(&[("Host", "localhost:8766"), ("Origin", "http://localhost"), ("oRiGiN", "http://localhost")]));
        assert!(!allowed(&[("Host", "localhost:8766"), ("Origin", "http://localhost"), ("Origin", "https://evil.example")]));
    }

    #[test]
    fn listener_port_is_enforced_without_hardcoding_and_zero_is_rejected() {
        let peer = Some("127.0.0.1:50123".parse().unwrap());
        assert!(health_request_allowed(peer, [("Host", "127.0.0.1:8878")], 8878));
        assert!(!health_request_allowed(peer, [("Host", "127.0.0.1:8766")], 8878));
        assert!(!health_request_allowed(peer, [("Host", "127.0.0.1:0")], 0));
    }
}
