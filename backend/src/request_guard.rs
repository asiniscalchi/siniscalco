//! Refuses requests that other websites make through the owner's browser.
//!
//! The app has no login, so it relies on the headers a web page cannot forge: `Host` (DNS
//! rebinding), `Origin` (cross-site requests) and `Content-Type` (requests sent without a CORS
//! preflight).

use std::{
    net::{Ipv4Addr, Ipv6Addr},
    sync::Arc,
};

use axum::{
    extract::{OriginalUri, Request, State},
    http::{HeaderMap, Method, StatusCode, header, uri::Authority},
    middleware::Next,
    response::{IntoResponse, Response},
};
use tracing::warn;

/// Accepts IP addresses, `localhost` and the configured names, on any port.
///
/// DNS rebinding needs a domain name, so an IP address in `Host` is always safe. Browsers always
/// send `Host`: a request without it does not come from a website.
pub async fn require_known_host(
    State(allowed_hosts): State<Arc<[String]>>,
    request: Request,
    next: Next,
) -> Response {
    let is_known = |authority: Option<Authority>| {
        authority.is_some_and(|authority| is_known_host(authority.host(), &allowed_hosts))
    };
    let headers = request.headers();
    if headers.contains_key(header::HOST) && !is_known(host_authority(headers)) {
        return reject(&request, StatusCode::FORBIDDEN, "host is not allowed");
    }
    // An absolute-form request URI (`GET http://host/path`) names a host of its own.
    if let Some(authority) = request.uri().authority()
        && !is_known(parse_authority(authority.as_str()))
    {
        return reject(&request, StatusCode::FORBIDDEN, "URI host is not allowed");
    }
    next.run(request).await
}

/// Warns about `ALLOWED_HOSTS` entries that no `Host` header can match.
pub fn warn_about_unusable_hosts(allowed_hosts: &[String]) {
    for entry in allowed_hosts {
        let usable = !entry.contains('*')
            && parse_authority(entry).is_some_and(|authority| authority.host() == entry);
        if !usable {
            warn!(
                ?entry,
                "ignoring ALLOWED_HOSTS entry: expected a host name such as nas.local, \
                 without scheme, port or path"
            );
        }
    }
}

/// Refuses an `Origin` other than the one the request is addressed to. Clients that are not
/// browsers do not send `Origin` and are accepted.
pub async fn require_same_origin(request: Request, next: Next) -> Response {
    let headers = request.headers();
    let same_origin = headers.get_all(header::ORIGIN).iter().all(|origin| {
        origin
            .to_str()
            .is_ok_and(|origin| is_own_origin(origin, headers))
    });
    if !same_origin {
        return reject(&request, StatusCode::FORBIDDEN, "origin is not allowed");
    }
    next.run(request).await
}

/// Accepts only `POST` with a JSON body, which a web page cannot send cross-site without a CORS
/// preflight.
pub async fn require_json_post(request: Request, next: Next) -> Response {
    if request.method() != Method::POST {
        let response = reject(
            &request,
            StatusCode::METHOD_NOT_ALLOWED,
            "method is not POST",
        );
        return ([(header::ALLOW, "POST")], response).into_response();
    }
    if !has_json_content_type(request.headers()) {
        return reject(
            &request,
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "content type is not application/json",
        );
    }
    next.run(request).await
}

/// Returns `None` unless there is exactly one valid `Host`.
fn host_authority(headers: &HeaderMap) -> Option<Authority> {
    let mut hosts = headers.get_all(header::HOST).iter();
    match (hosts.next(), hosts.next()) {
        (Some(host), None) => parse_authority(host.to_str().ok()?),
        _ => None,
    }
}

/// Accepts only `host` or `host:port`. `Authority` alone also accepts user information and ports
/// that are not valid numbers.
fn parse_authority(value: &str) -> Option<Authority> {
    let authority: Authority = value.parse().ok()?;
    let after_host = value.strip_prefix(authority.host())?;
    let valid = after_host.is_empty()
        || after_host.strip_prefix(':').is_some_and(|port| {
            // `u16` also parses a leading `+`.
            port.bytes().all(|byte| byte.is_ascii_digit()) && port.parse::<u16>().is_ok()
        });
    valid.then_some(authority)
}

fn is_known_host(host: &str, allowed_hosts: &[String]) -> bool {
    let ipv6 = host
        .strip_prefix('[')
        .and_then(|host| host.strip_suffix(']'));

    host.eq_ignore_ascii_case("localhost")
        || host.parse::<Ipv4Addr>().is_ok()
        || ipv6.is_some_and(|host| host.parse::<Ipv6Addr>().is_ok())
        || allowed_hosts
            .iter()
            .any(|allowed| host.eq_ignore_ascii_case(allowed))
}

/// The app is served over plain HTTP, so its own origin is always `http://` followed by `Host`.
fn is_own_origin(origin: &str, headers: &HeaderMap) -> bool {
    let origin = origin.strip_prefix("http://").and_then(parse_authority);

    match (origin, host_authority(headers)) {
        (Some(origin), Some(host)) => {
            origin.host().eq_ignore_ascii_case(host.host())
                && origin.port_u16().unwrap_or(80) == host.port_u16().unwrap_or(80)
        }
        _ => false,
    }
}

fn has_json_content_type(headers: &HeaderMap) -> bool {
    headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .is_some_and(|mime| mime.trim().eq_ignore_ascii_case("application/json"))
}

/// Logs the path without the query string, which can carry a GraphQL document.
fn reject(request: &Request, status: StatusCode, reason: &'static str) -> Response {
    let headers = request.headers();
    // Nested routers strip their prefix from the request URI.
    let uri = request
        .extensions()
        .get::<OriginalUri>()
        .map_or(request.uri(), |original| &original.0);
    warn!(
        method = %request.method(),
        path = uri.path(),
        host = ?headers.get(header::HOST),
        origin = ?headers.get(header::ORIGIN),
        status = status.as_u16(),
        reason,
        "rejected request"
    );
    (status, reason).into_response()
}
