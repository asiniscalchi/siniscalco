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
    let known = match request.headers().get(header::HOST) {
        Some(_) => host_authority(request.headers())
            .is_some_and(|authority| is_known_host(authority.host(), &allowed_hosts)),
        None => request
            .uri()
            .authority()
            .is_none_or(|authority| is_known_host(authority.host(), &allowed_hosts)),
    };
    if !known {
        return reject(&request, StatusCode::FORBIDDEN, "host is not allowed");
    }
    next.run(request).await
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

fn host_authority(headers: &HeaderMap) -> Option<Authority> {
    headers.get(header::HOST)?.to_str().ok()?.parse().ok()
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
    let origin = origin
        .strip_prefix("http://")
        .and_then(|authority| authority.parse::<Authority>().ok());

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
