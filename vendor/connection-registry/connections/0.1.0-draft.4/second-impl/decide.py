#!/usr/bin/env python3
import sys
import json
import hashlib
import re
from urllib.parse import urlparse, parse_qsl, urlencode, urlunparse

KNOWN_ROLES = {
    "identity-contact", "compute", "data-feed", "catalog",
    "blob-store", "distributor", "rendezvous", "relay"
}

ROUTE_KINDS = {"local", "lan", "direct", "rendezvous", "relay", "file"}

WORD_RE = re.compile(r"^[a-z][a-z0-9-]{0,47}$")

CREDENTIAL_QUERY_PREFIXES = (
    "sig", "signature", "token", "secret", "password", "credential",
    "key", "sas", "auth", "x-amz-", "x-goog-"
)

CREDENTIAL_QUERY_EXACT = {
    "key", "api_key", "api-key", "apikey", "access_token", "access-key",
    "refresh_token", "id_token", "token", "jwt", "password", "secret",
    "client_secret", "secret_key", "private_key", "authorization", "auth",
    "bearer", "code", "cookie", "session", "sessionid", "session_id",
    "signature", "sig"
}

LOCAL_HOSTNAMES = {"localhost"}
LOCAL_DOMAIN_SUFFIXES = (".localhost", ".local", ".internal")

def is_local_address(host: str) -> bool:
    host_lower = host.lower()
    if host_lower in LOCAL_HOSTNAMES:
        return True
    for suffix in LOCAL_DOMAIN_SUFFIXES:
        if host_lower.endswith(suffix):
            return True
    return False

def is_private_ip(host: str) -> bool:
    try:
        parts = host.split(".")
        if len(parts) == 4:
            a, b, c, d = map(int, parts)
            if a == 127:
                return True
            if a == 10:
                return True
            if a == 172 and 16 <= b <= 31:
                return True
            if a == 192 and b == 168:
                return True
            if a == 169 and b == 254:
                return True
    except ValueError:
        pass
    if host.startswith("fc00:") or host.startswith("fd00:"):
        return True
    if host.startswith("fe80:"):
        return True
    if host == "::1":
        return True
    return False

def resolve_dot_segments(path: str) -> str:
    if not path:
        return "/"
    parts = path.split("/")
    resolved = []
    for part in parts:
        if part == "" or part == ".":
            continue
        elif part == "..":
            if resolved:
                resolved.pop()
        else:
            resolved.append(part)
    result = "/" + "/".join(resolved)
    if path.endswith("/") and result != "/":
        result += "/"
    return result


def canonical_endpoint_identity(url: str):
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        return None, "endpoint-invalid"
    if parsed.username or parsed.password:
        return None, "endpoint-invalid"
    if parsed.fragment:
        return None, "endpoint-invalid"
    host = parsed.hostname
    if not host:
        return None, "endpoint-invalid"
    is_ipv6 = parsed.netloc.startswith("[")
    try:
        host = host.encode("idna").decode("ascii")
    except UnicodeError:
        return None, "endpoint-invalid"
    host = host.lower().rstrip(".")
    is_local = is_local_address(host) or is_private_ip(host)
    if parsed.scheme == "http" and not is_local:
        return None, "endpoint-invalid"
    port = parsed.port
    default_port = 443 if parsed.scheme == "https" else 80
    if port == default_port:
        port = None
    query_params = parse_qsl(parsed.query, keep_blank_values=True)
    filtered_query = []
    for k, v in query_params:
        kl = k.lower()
        if any(kl.startswith(p) for p in CREDENTIAL_QUERY_PREFIXES):
            return None, "endpoint-invalid"
        if kl in CREDENTIAL_QUERY_EXACT:
            return None, "endpoint-invalid"
        filtered_query.append((k, v))
    query = urlencode(filtered_query)
    path = resolve_dot_segments(parsed.path)
    if not path:
        path = "/"
    netloc = host
    if is_ipv6:
        netloc = f"[{netloc}]"
    if port is not None:
        netloc += f":{port}"
    canonical = urlunparse((parsed.scheme, netloc, path, "", query, ""))
    return canonical, None


def validate_call(call):
    if not isinstance(call, dict):
        return False
    allowed_keys = {"role", "operation", "categories", "capability", "routeAvailable"}
    if not set(call.keys()).issubset(allowed_keys):
        return False
    role = call.get("role")
    operation = call.get("operation")
    categories = call.get("categories")
    capability = call.get("capability")
    has_route_available = "routeAvailable" in call
    route_available = call.get("routeAvailable")
    if role not in KNOWN_ROLES:
        return False
    if not isinstance(operation, str) or not WORD_RE.match(operation):
        return False
    if not isinstance(categories, list) or len(categories) == 0:
        return False
    for cat in categories:
        if not isinstance(cat, str) or not WORD_RE.match(cat):
            return False
    if capability is not None:
        if not isinstance(capability, str) or not WORD_RE.match(capability):
            return False
    if has_route_available and not isinstance(route_available, bool):
        return False
    return True


def covers_grant(grant, call):
    if call["operation"] not in grant["scope"]["operations"]:
        return False
    call_cats = set(call["categories"])
    grant_cats = set(grant["scope"]["categories"])
    if not call_cats.issubset(grant_cats):
        return False
    return True


def decide(state, call):
    if not validate_call(call):
        return {"decision": "invalid"}

    role = call["role"]
    capability = call.get("capability")
    slot = f"{role}:{capability}" if capability is not None else role

    selected = state.get("selected", {}).get(slot)
    if not selected or selected.get("connection") is None:
        result = {
            "decision": "local",
            "role": role,
            "via": "no-connection",
            "destination": None,
            "reasons": "no connection selected for this slot"
        }
        if capability is not None:
            result["capability"] = capability
        return result

    conn_ref = selected["connection"]
    conn_id, conn_rev = conn_ref[0], conn_ref[1]
    connections = state.get("connections", {})
    conn_data = connections.get(conn_id)
    if not conn_data:
        result = {
            "decision": "unavailable",
            "role": role,
            "connection": conn_ref,
            "via": "unknown",
            "destination": None,
            "reasons": "connection missing"
        }
        if capability is not None:
            result["capability"] = capability
        return result
    versions = conn_data.get("versions", {})
    conn_record = versions.get(str(conn_rev))
    if not conn_record:
        result = {
            "decision": "unavailable",
            "role": role,
            "connection": conn_ref,
            "via": "unknown",
            "destination": None,
            "reasons": "connection revision missing"
        }
        if capability is not None:
            result["capability"] = capability
        return result

    if conn_record.get("role") != role:
        result = {
            "decision": "local",
            "role": role,
            "via": "no-connection",
            "destination": None,
            "reasons": "no connection selected for this slot"
        }
        if capability is not None:
            result["capability"] = capability
        return result

    if capability is not None and conn_record.get("capability") != capability:
        result = {
            "decision": "local",
            "role": role,
            "via": "no-connection",
            "destination": None,
            "reasons": "no connection selected for this slot"
        }
        if capability is not None:
            result["capability"] = capability
        return result

    routes = conn_record.get("routes", [])
    selected_route_idx = conn_record.get("selectedRoute")
    if not isinstance(selected_route_idx, int) or selected_route_idx < 0 or selected_route_idx >= len(routes):
        result = {
            "decision": "unavailable",
            "role": role,
            "connection": conn_ref,
            "via": "unknown",
            "destination": None,
            "reasons": "selectedRoute out of bounds"
        }
        if capability is not None:
            result["capability"] = capability
        return result
    route = routes[selected_route_idx]
    route_kind = route.get("kind")
    if route_kind not in ROUTE_KINDS:
        result = {
            "decision": "unavailable",
            "role": role,
            "connection": conn_ref,
            "via": "unknown",
            "destination": None,
            "reasons": "invalid route kind"
        }
        if capability is not None:
            result["capability"] = capability
        return result

    if route_kind in ("local", "file"):
        result = {
            "decision": "local",
            "role": role,
            "connection": conn_ref,
            "via": route_kind,
            "destination": None,
            "reasons": f"{route_kind} route has no network destination"
        }
        if capability is not None:
            result["capability"] = capability
        return result

    provider_id = conn_record.get("provider")
    providers = state.get("providers", {})
    provider_data = providers.get(provider_id)
    if not provider_data:
        result = {
            "decision": "unavailable",
            "role": role,
            "connection": conn_ref,
            "via": route_kind,
            "destination": None,
            "reasons": "provider-missing"
        }
        if capability is not None:
            result["capability"] = capability
        return result
    provider = provider_data.get("value", {})

    endpoint_id = route.get("endpointId")
    if endpoint_id is None:
        result = {
            "decision": "unavailable",
            "role": role,
            "connection": conn_ref,
            "via": route_kind,
            "destination": None,
            "reasons": "endpoint-missing"
        }
        if capability is not None:
            result["capability"] = capability
        return result

    endpoints = provider.get("endpoints", [])
    endpoint = next((e for e in endpoints if e.get("id") == endpoint_id), None)
    if not endpoint:
        result = {
            "decision": "unavailable",
            "role": role,
            "connection": conn_ref,
            "via": route_kind,
            "destination": None,
            "reasons": "endpoint-missing"
        }
        if capability is not None:
            result["capability"] = capability
        return result

    endpoint_url = endpoint.get("url")
    if not endpoint_url:
        result = {
            "decision": "unavailable",
            "role": role,
            "connection": conn_ref,
            "via": route_kind,
            "destination": None,
            "reasons": "endpoint-invalid"
        }
        if capability is not None:
            result["capability"] = capability
        return result

    destination, err = canonical_endpoint_identity(endpoint_url)
    if err:
        result = {
            "decision": "unavailable",
            "role": role,
            "connection": conn_ref,
            "via": route_kind,
            "destination": None,
            "reasons": err
        }
        if capability is not None:
            result["capability"] = capability
        return result

    if call.get("routeAvailable") is False:
        result = {
            "decision": "unavailable",
            "role": role,
            "connection": conn_ref,
            "via": route_kind,
            "destination": destination,
            "reasons": "routeAvailable is false"
        }
        if capability is not None:
            result["capability"] = capability
        return result

    grants = state.get("grants", [])
    role_grants_at_dest = [
        g for g in grants
        if g.get("role") == role and g.get("destination") == destination
    ]

    for grant in role_grants_at_dest:
        if grant.get("effect") == "deny" and covers_grant(grant, call):
            result = {
                "decision": "deny",
                "role": role,
                "connection": conn_ref,
                "via": route_kind,
                "destination": destination,
                "grant": grant.get("id"),
                "reasons": "covering deny grant"
            }
            if capability is not None:
                result["capability"] = capability
            return result

    for grant in role_grants_at_dest:
        if grant.get("effect") == "allow" and covers_grant(grant, call):
            result = {
                "decision": "allow",
                "role": role,
                "connection": conn_ref,
                "via": route_kind,
                "destination": destination,
                "grant": grant.get("id"),
                "reasons": "covering allow grant"
            }
            if capability is not None:
                result["capability"] = capability
            return result

    allow_grants_at_dest = [g for g in role_grants_at_dest if g.get("effect") == "allow"]
    if allow_grants_at_dest:
        all_ops = set()
        all_cats = set()
        for g in allow_grants_at_dest:
            all_ops.update(g["scope"]["operations"])
            all_cats.update(g["scope"]["categories"])
        call_ops = set([call["operation"]])
        call_cats = set(call["categories"])
        added_ops = sorted(call_ops - all_ops)
        added_cats = sorted(call_cats - all_cats)
        change = {
            "kind": "scope-changed",
            "addedOperations": added_ops,
            "addedCategories": added_cats
        }
        # RULES section 7 step 7 (draft 3): a member `combination: true`, present only when both arrays are empty. Added by platform, not by the implementer.
        if not added_ops and not added_cats:
            change["combination"] = True
    else:
        other_dest_grants = [
            g for g in grants
            if g.get("role") == role and g.get("effect") == "allow" and g.get("destination") != destination
        ]
        if other_dest_grants:
            prev_dests = sorted(set(g["destination"] for g in other_dest_grants))
            change = {
                "kind": "destination-changed",
                "previousDestinations": prev_dests
            }
        else:
            change = {"kind": "first-use"}

    proposed_categories = sorted(set(call["categories"]))
    proposed = {
        "role": role,
        "destination": destination,
        "scope": {
            "operations": [call["operation"]],
            "categories": proposed_categories
        }
    }
    canonical_json = json.dumps(proposed, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    sha256 = hashlib.sha256(canonical_json.encode("utf-8")).hexdigest()[:32]
    decision_id = f"decision:{sha256}"

    result = {
        "decision": "decisionRequired",
        "role": role,
        "connection": conn_ref,
        "via": route_kind,
        "destination": destination,
        "decisionId": decision_id,
        "change": change,
        "proposed": proposed,
        "reasons": "no covering grant"
    }
    if capability is not None:
        result["capability"] = capability
    return result


def main():
    data = json.load(sys.stdin)
    state = data.get("state", {})
    call = data.get("call", {})
    result = decide(state, call)
    json.dump(result, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()