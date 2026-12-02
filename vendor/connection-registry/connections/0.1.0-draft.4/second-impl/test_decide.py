#!/usr/bin/env python3
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))

def run_decide(state, call):
    result = subprocess.run([sys.executable, os.path.join(HERE, 'decide.py')], input=json.dumps({'state': state, 'call': call}), capture_output=True, text=True)
    if result.returncode != 0:
        raise RuntimeError(f"stderr={result.stderr}")
    return json.loads(result.stdout.strip())

def test(name, state, call, expected_decision, **expected_fields):
    out = run_decide(state, call)
    if out.get('decision') != expected_decision:
        print(f'FAIL {name}: expected {expected_decision}, got {out.get("decision")}: {out}')
        return False
    for key, value in expected_fields.items():
        if out.get(key) != value:
            print(f'FAIL {name}: expected {key}={value}, got {out.get(key)}')
            return False
    print(f'PASS {name}: {out.get("decision")}')
    return True

base_state = {
    'format': 'test', 'revision': 1,
    'providers': {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://example.com'}]}}},
    'connections': {'conn:test': {'head': 1, 'versions': {'1': {'id': 'conn:test', 'revision': 1, 'role': 'compute', 'provider': 'service:test', 'endpointId': 'ep1', 'profile': {'profile': 'p1', 'version': '1'}, 'authorityRef': None, 'routes': [{'kind': 'direct', 'endpointId': 'ep1'}], 'selectedRoute': 0, 'secretRef': None, 'label': 'test', 'visibility': 'public'}}}},
    'selected': {'compute': {'revision': 1, 'connection': ['conn:test', 1]}},
    'grants': [],
    'receipts': {}
}

base_call = {'role': 'compute', 'operation': 'read', 'categories': ['data']}

# Test 1: Invalid call (missing role)
test('invalid call', {}, {'operation': 'read', 'categories': ['data']}, 'invalid')

# Test 2: Invalid call (capability not a short lowercase word)
test('invalid capability uppercase', base_state, {**base_call, 'capability': 'Speech'}, 'invalid')
test('invalid capability with space', base_state, {**base_call, 'capability': 'speech to text'}, 'invalid')
test('invalid capability empty', base_state, {**base_call, 'capability': ''}, 'invalid')
test('invalid capability null is valid', base_state, {**base_call, 'capability': None}, 'decisionRequired')

# Test 3: Invalid call (routeAvailable not a boolean)
test('invalid routeAvailable string', base_state, {**base_call, 'routeAvailable': 'true'}, 'invalid')
test('invalid routeAvailable number', base_state, {**base_call, 'routeAvailable': 1}, 'invalid')
test('invalid routeAvailable null', base_state, {**base_call, 'routeAvailable': None}, 'invalid')
test('valid routeAvailable true', base_state, {**base_call, 'routeAvailable': True}, 'decisionRequired')
test('valid routeAvailable false', base_state, {**base_call, 'routeAvailable': False}, 'unavailable')

# Test 4: No connection selected for slot
test('no connection', {'format': 'test', 'revision': 1, 'providers': {}, 'connections': {}, 'selected': {}, 'grants': [], 'receipts': {}}, base_call, 'local', via='no-connection', destination=None)

# Test 5: No connection selected for capability slot
state5 = dict(base_state)
state5['selected'] = {'compute:speech': {'revision': 1, 'connection': ['conn:test', 1]}}
call5 = {**base_call, 'capability': 'speech'}
test('no connection for capability slot', state5, call5, 'local', via='no-connection', destination=None, capability='speech')

# Test 6: Provider missing
state6 = dict(base_state)
state6['providers'] = {}
test('provider missing', state6, base_call, 'unavailable', reasons='provider-missing', destination=None)

# Test 7: Endpoint missing (route has no endpointId)
state7 = dict(base_state)
state7['connections'] = {'conn:test': {'head': 1, 'versions': {'1': {'id': 'conn:test', 'revision': 1, 'role': 'compute', 'provider': 'service:test', 'endpointId': 'ep1', 'profile': {'profile': 'p1', 'version': '1'}, 'authorityRef': None, 'routes': [{'kind': 'direct'}], 'selectedRoute': 0, 'secretRef': None, 'label': 'test', 'visibility': 'public'}}}}
test('endpoint missing (no endpointId on route)', state7, base_call, 'unavailable', reasons='endpoint-missing', destination=None)

# Test 8: Endpoint missing (provider has no such endpoint)
state8 = dict(base_state)
state8['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': []}}}
test('endpoint missing (provider has no endpoints)', state8, base_call, 'unavailable', reasons='endpoint-missing', destination=None)

# Test 9: Endpoint invalid (http to non-local)
state9 = dict(base_state)
state9['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'http://example.com'}]}}}
test('endpoint invalid http to non-local', state9, base_call, 'unavailable', reasons='endpoint-invalid', destination=None)

# Test 10: Endpoint valid (http to localhost)
state10 = dict(base_state)
state10['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'http://localhost:8080'}]}}}
test('endpoint valid http to localhost', state10, base_call, 'decisionRequired', destination='http://localhost:8080/')

# Test 11: Endpoint valid (http to 127.0.0.1)
state11 = dict(base_state)
state11['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'http://127.0.0.1:8080'}]}}}
test('endpoint valid http to 127.0.0.1', state11, base_call, 'decisionRequired', destination='http://127.0.0.1:8080/')

# Test 12: Endpoint valid (http to private IP)
state12 = dict(base_state)
state12['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'http://10.0.0.1:8080'}]}}}
test('endpoint valid http to 10.0.0.1', state12, base_call, 'decisionRequired', destination='http://10.0.0.1:8080/')

# Test 13: Endpoint valid (http to .local domain)
state13 = dict(base_state)
state13['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'http://myhost.local:8080'}]}}}
test('endpoint valid http to .local', state13, base_call, 'decisionRequired', destination='http://myhost.local:8080/')

# Test 14: Endpoint valid (https)
state14 = dict(base_state)
state14['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://example.com'}]}}}
test('endpoint valid https', state14, base_call, 'decisionRequired', destination='https://example.com/')

# Test 15: Scheme is part of identity (http vs https)
state15a = dict(base_state)
state15a['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'http://localhost:8080'}]}}}
state15b = dict(base_state)
state15b['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://localhost:8080'}]}}}
out_a = run_decide(state15a, base_call)
out_b = run_decide(state15b, base_call)
assert out_a.get('destination') != out_b.get('destination'), f"http and https should be different destinations: {out_a.get('destination')} vs {out_b.get('destination')}"
print(f'PASS scheme part of identity: {out_a.get("destination")} vs {out_b.get("destination")}')

# Test 16: Local route
state16 = dict(base_state)
state16['connections'] = {'conn:test': {'head': 1, 'versions': {'1': {'id': 'conn:test', 'revision': 1, 'role': 'compute', 'provider': 'service:test', 'endpointId': 'ep1', 'profile': {'profile': 'p1', 'version': '1'}, 'authorityRef': None, 'routes': [{'kind': 'local'}], 'selectedRoute': 0, 'secretRef': None, 'label': 'test', 'visibility': 'public'}}}}
test('local route', state16, base_call, 'local', via='local', destination=None)

# Test 17: File route
state17 = dict(base_state)
state17['connections'] = {'conn:test': {'head': 1, 'versions': {'1': {'id': 'conn:test', 'revision': 1, 'role': 'compute', 'provider': 'service:test', 'endpointId': 'ep1', 'profile': {'profile': 'p1', 'version': '1'}, 'authorityRef': None, 'routes': [{'kind': 'file'}], 'selectedRoute': 0, 'secretRef': None, 'label': 'test', 'visibility': 'public'}}}}
test('file route', state17, base_call, 'local', via='file', destination=None)

# Test 18: routeAvailable false
call18 = dict(base_call)
call18['routeAvailable'] = False
test('routeAvailable false', base_state, call18, 'unavailable', reasons='routeAvailable is false', destination='https://example.com/')

# Test 19: Covering deny
state19 = dict(base_state)
state19['grants'] = [{'id': 'grant:1', 'role': 'compute', 'destination': 'https://example.com/', 'scope': {'operations': ['read'], 'categories': ['data']}, 'effect': 'deny', 'createdAtRevision': 1}]
test('covering deny', state19, base_call, 'deny', grant='grant:1')

# Test 20: Covering allow
state20 = dict(base_state)
state20['grants'] = [{'id': 'grant:1', 'role': 'compute', 'destination': 'https://example.com/', 'scope': {'operations': ['read'], 'categories': ['data']}, 'effect': 'allow', 'createdAtRevision': 1}]
test('covering allow', state20, base_call, 'allow', grant='grant:1')

# Test 21: Deny wins over allow
state21 = dict(base_state)
state21['grants'] = [
    {'id': 'grant:1', 'role': 'compute', 'destination': 'https://example.com/', 'scope': {'operations': ['read'], 'categories': ['data']}, 'effect': 'allow', 'createdAtRevision': 1},
    {'id': 'grant:2', 'role': 'compute', 'destination': 'https://example.com/', 'scope': {'operations': ['read'], 'categories': ['data']}, 'effect': 'deny', 'createdAtRevision': 2}
]
test('deny wins', state21, base_call, 'deny', grant='grant:2')

# Test 22: First-use
out = run_decide(base_state, base_call)
assert out.get('decision') == 'decisionRequired', f"expected decisionRequired, got {out.get('decision')}"
assert out.get('change', {}).get('kind') == 'first-use', f"expected kind=first-use, got {out.get('change', {}).get('kind')}"
print('PASS first-use')

# Test 23: Destination-changed
state23 = dict(base_state)
state23['grants'] = [{'id': 'grant:1', 'role': 'compute', 'destination': 'https://other.com/', 'scope': {'operations': ['read'], 'categories': ['data']}, 'effect': 'allow', 'createdAtRevision': 1}]
out = run_decide(state23, base_call)
assert out.get('decision') == 'decisionRequired', f"expected decisionRequired, got {out.get('decision')}"
assert out.get('change', {}).get('kind') == 'destination-changed', f"expected kind=destination-changed, got {out.get('change', {}).get('kind')}"
assert out.get('change', {}).get('previousDestinations') == ['https://other.com/'], f"expected previousDestinations=['https://other.com/'], got {out.get('change', {}).get('previousDestinations')}"
print('PASS destination-changed')

# Test 24: Scope-changed (added operation)
state24 = dict(base_state)
state24['grants'] = [{'id': 'grant:1', 'role': 'compute', 'destination': 'https://example.com/', 'scope': {'operations': ['write'], 'categories': ['data']}, 'effect': 'allow', 'createdAtRevision': 1}]
out = run_decide(state24, base_call)
assert out.get('decision') == 'decisionRequired', f"expected decisionRequired, got {out.get('decision')}"
assert out.get('change', {}).get('kind') == 'scope-changed', f"expected kind=scope-changed, got {out.get('change', {}).get('kind')}"
assert out.get('change', {}).get('addedOperations') == ['read'], f"expected addedOperations=['read'], got {out.get('change', {}).get('addedOperations')}"
print('PASS scope-changed op')

# Test 25: Scope-changed (added category)
state25 = dict(base_state)
state25['grants'] = [{'id': 'grant:1', 'role': 'compute', 'destination': 'https://example.com/', 'scope': {'operations': ['read'], 'categories': ['data']}, 'effect': 'allow', 'createdAtRevision': 1}]
call25 = dict(base_call)
call25['categories'] = ['data', 'extra']
out = run_decide(state25, call25)
assert out.get('decision') == 'decisionRequired', f"expected decisionRequired, got {out.get('decision')}"
assert out.get('change', {}).get('kind') == 'scope-changed', f"expected kind=scope-changed, got {out.get('change', {}).get('kind')}"
assert out.get('change', {}).get('addedCategories') == ['extra'], f"expected addedCategories=['extra'], got {out.get('change', {}).get('addedCategories')}"
print('PASS scope-changed cat')

# Test 26: Scope-changed with duplicate categories in call (should be deduplicated)
state26 = dict(base_state)
state26['grants'] = [{'id': 'grant:1', 'role': 'compute', 'destination': 'https://example.com/', 'scope': {'operations': ['read'], 'categories': ['data']}, 'effect': 'allow', 'createdAtRevision': 1}]
call26 = dict(base_call)
call26['categories'] = ['data', 'extra', 'extra', 'another']
out = run_decide(state26, call26)
assert out.get('decision') == 'decisionRequired', f"expected decisionRequired, got {out.get('decision')}"
assert out.get('change', {}).get('kind') == 'scope-changed', f"expected kind=scope-changed, got {out.get('change', {}).get('kind')}"
assert out.get('change', {}).get('addedCategories') == ['another', 'extra'], f"expected addedCategories=['another', 'extra'], got {out.get('change', {}).get('addedCategories')}"
print('PASS scope-changed cat dedup')

# Test 27: Same call same decisionId
decision_ids = []
for i in range(2):
    out = run_decide(base_state, base_call)
    decision_ids.append(out.get('decisionId'))
assert decision_ids[0] == decision_ids[1], f"decisionId should be stable: {decision_ids}"
print(f'PASS same decisionId: {decision_ids[0]}')

# Test 28: Different operation different decisionId
out = run_decide(base_state, {**base_call, 'operation': 'write'})
assert out.get('decisionId') != decision_ids[0], f"different operation should give different decisionId"
print(f'PASS different operation different decisionId: {out.get("decisionId")}')

# Test 29: Different category different decisionId
out = run_decide(base_state, {**base_call, 'categories': ['other']})
assert out.get('decisionId') != decision_ids[0], f"different category should give different decisionId"
print(f'PASS different category different decisionId: {out.get("decisionId")}')

# Test 30: Different destination different decisionId
state30 = dict(base_state)
state30['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://other.com'}]}}}
out = run_decide(state30, base_call)
assert out.get('decisionId') != decision_ids[0], f"different destination should give different decisionId"
print(f'PASS different destination different decisionId: {out.get("decisionId")}')

# Test 31: Query parameter order preserved (different order = different destination)
state31a = dict(base_state)
state31a['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://example.com?a=1&b=2'}]}}}
out_a = run_decide(state31a, base_call)

state31b = dict(base_state)
state31b['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://example.com?b=2&a=1'}]}}}
out_b = run_decide(state31b, base_call)

assert out_a.get('decisionId') != out_b.get('decisionId'), f"query order should affect decisionId"
assert out_a.get('destination') != out_b.get('destination'), f"query order should affect destination"
print(f'PASS query order preserved (different decisionId)')
print(f'  dest a: {out_a.get("destination")}')
print(f'  dest b: {out_b.get("destination")}')

# Test 32: Capability in result when call has capability
state32 = dict(base_state)
state32['selected'] = {'compute:speech': {'revision': 1, 'connection': ['conn:test', 1]}}
state32['connections'] = {'conn:test': {'head': 1, 'versions': {'1': {'id': 'conn:test', 'revision': 1, 'role': 'compute', 'capability': 'speech', 'provider': 'service:test', 'endpointId': 'ep1', 'profile': {'profile': 'p1', 'version': '1'}, 'authorityRef': None, 'routes': [{'kind': 'direct', 'endpointId': 'ep1'}], 'selectedRoute': 0, 'secretRef': None, 'label': 'test', 'visibility': 'public'}}}}
call32 = {**base_call, 'capability': 'speech'}
out = run_decide(state32, call32)
assert out.get('capability') == 'speech', f"expected capability=speech, got {out.get('capability')}"
print(f'PASS capability in result: {out.get("capability")}')

# Test 33: Capability in result for all decision types
for decision_type, state_mod, call_mod in [
    ('local', {'selected': {}}, {}),
    ('unavailable', {'providers': {}}, {}),
    ('deny', {'grants': [{'id': 'g1', 'role': 'compute', 'destination': 'https://example.com/', 'scope': {'operations': ['read'], 'categories': ['data']}, 'effect': 'deny', 'createdAtRevision': 1}]}, {}),
    ('allow', {'grants': [{'id': 'g1', 'role': 'compute', 'destination': 'https://example.com/', 'scope': {'operations': ['read'], 'categories': ['data']}, 'effect': 'allow', 'createdAtRevision': 1}]}, {}),
    ('decisionRequired', {}, {}),
]:
    s = dict(base_state)
    s.update(state_mod)
    s['selected'] = {'compute:speech': {'revision': 1, 'connection': ['conn:test', 1]}}
    s['connections'] = {'conn:test': {'head': 1, 'versions': {'1': {'id': 'conn:test', 'revision': 1, 'role': 'compute', 'capability': 'speech', 'provider': 'service:test', 'endpointId': 'ep1', 'profile': {'profile': 'p1', 'version': '1'}, 'authorityRef': None, 'routes': [{'kind': 'direct', 'endpointId': 'ep1'}], 'selectedRoute': 0, 'secretRef': None, 'label': 'test', 'visibility': 'public'}}}}
    c = {**base_call, 'capability': 'speech'}
    c.update(call_mod)
    out = run_decide(s, c)
    assert out.get('capability') == 'speech', f"{decision_type}: expected capability=speech, got {out.get('capability')}"
    print(f'PASS capability in {decision_type} result')

# Test 34: Credential query parameter rejected (segment rule)
state34 = dict(base_state)
state34['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://example.com?sig=abc'}]}}}
test('credential query segment rule (sig)', state34, base_call, 'unavailable', reasons='endpoint-invalid')

# Test 35: Credential query parameter rejected (exact name list)
state35 = dict(base_state)
state35['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://example.com?api_key=abc'}]}}}
test('credential query exact name (api_key)', state35, base_call, 'unavailable', reasons='endpoint-invalid')

# Test 36: Benign query parameter allowed
state36 = dict(base_state)
state36['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://example.com?tenant=a&api-version=1'}]}}}
out = run_decide(state36, base_call)
assert out.get('decision') == 'decisionRequired', f"expected decisionRequired, got {out.get('decision')}"
assert out.get('destination') == 'https://example.com/?tenant=a&api-version=1', f"expected destination with benign query, got {out.get('destination')}"
print(f'PASS benign query allowed: {out.get("destination")}')

# Test 37: Port omitted when default for scheme
state37a = dict(base_state)
state37a['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://example.com:443'}]}}}
out_a = run_decide(state37a, base_call)
assert out_a.get('destination') == 'https://example.com/', f"expected default port omitted, got {out_a.get('destination')}"

state37b = dict(base_state)
state37b['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'http://localhost:80'}]}}}
out_b = run_decide(state37b, base_call)
assert out_b.get('destination') == 'http://localhost/', f"expected default port omitted for http, got {out_b.get('destination')}"
print(f'PASS default port omitted: https={out_a.get("destination")}, http={out_b.get("destination")}')

# Test 38: Non-default port included
state38 = dict(base_state)
state38['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://example.com:8443'}]}}}
out = run_decide(state38, base_call)
assert out.get('destination') == 'https://example.com:8443/', f"expected non-default port included, got {out.get('destination')}"
print(f'PASS non-default port included: {out.get("destination")}')

# Test 39: Host lowercased, trailing dot removed
state39 = dict(base_state)
state39['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://EXAMPLE.COM./path'}]}}}
out = run_decide(state39, base_call)
assert out.get('destination') == 'https://example.com/path', f"expected lowercased host no trailing dot, got {out.get('destination')}"
print(f'PASS host lowercased no trailing dot: {out.get("destination")}')

# Test 40: Path and query as written (dot segments resolved by URL parser)
state40 = dict(base_state)
state40['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://example.com/foo/../bar?x=1'}]}}}
out = run_decide(state40, base_call)
assert out.get('destination') == 'https://example.com/bar?x=1', f"expected path normalized, got {out.get('destination')}"
print(f'PASS path normalized: {out.get("destination")}')

# Test 41: Percent-encoded path kept as written
state41 = dict(base_state)
state41['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://example.com/v1%2fv2'}]}}}
out = run_decide(state41, base_call)
assert out.get('destination') == 'https://example.com/v1%2fv2', f"expected percent-encoded path kept, got {out.get('destination')}"
print(f'PASS percent-encoded path kept: {out.get("destination")}')

# Test 42: IPv6 literal keeps brackets
state42 = dict(base_state)
state42['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://[::1]:8080'}]}}}
out = run_decide(state42, base_call)
assert out.get('destination') == 'https://[::1]:8080/', f"expected IPv6 with brackets, got {out.get('destination')}"
print(f'PASS IPv6 literal keeps brackets: {out.get("destination")}')

# Test 43: Internationalized host becomes punycode
state43 = dict(base_state)
state43['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://münchen.de'}]}}}
out = run_decide(state43, base_call)
assert out.get('destination') == 'https://xn--mnchen-3ya.de/', f"expected punycode, got {out.get('destination')}"
print(f'PASS internationalized host to punycode: {out.get("destination")}')

# Test 44: Root path with trailing slash (https://x.example.net/)
state44 = dict(base_state)
state44['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://x.example.net/'}]}}}
out = run_decide(state44, base_call)
assert out.get('destination') == 'https://x.example.net/', f"expected root path with trailing slash, got {out.get('destination')}"
print(f'PASS root path with trailing slash: {out.get("destination")}')

# Test 45: Root path without trailing slash (https://x.example.net)
state45 = dict(base_state)
state45['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://x.example.net'}]}}}
out = run_decide(state45, base_call)
assert out.get('destination') == 'https://x.example.net/', f"expected root path without trailing slash normalized to /, got {out.get('destination')}"
print(f'PASS root path without trailing slash: {out.get("destination")}')

# Test 46: Path with segments
state46 = dict(base_state)
state46['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://x.example.net/foo/bar'}]}}}
out = run_decide(state46, base_call)
assert out.get('destination') == 'https://x.example.net/foo/bar', f"expected path with segments, got {out.get('destination')}"
print(f'PASS path with segments: {out.get("destination")}')

# Test 47: Path with query
state47 = dict(base_state)
state47['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://x.example.net/path?query=value'}]}}}
out = run_decide(state47, base_call)
assert out.get('destination') == 'https://x.example.net/path?query=value', f"expected path with query, got {out.get('destination')}"
print(f'PASS path with query: {out.get("destination")}')

# Test 48: Root path with query
state48 = dict(base_state)
state48['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://x.example.net/?query=value'}]}}}
out = run_decide(state48, base_call)
assert out.get('destination') == 'https://x.example.net/?query=value', f"expected root path with query, got {out.get('destination')}"
print(f'PASS root path with query: {out.get("destination")}')

# Test 49: Grant matching for root path with trailing slash
state49 = dict(base_state)
state49['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://x.example.net/'}]}}}
state49['grants'] = [{'id': 'grant:1', 'role': 'compute', 'destination': 'https://x.example.net/', 'scope': {'operations': ['read'], 'categories': ['data']}, 'effect': 'allow', 'createdAtRevision': 1}]
out = run_decide(state49, base_call)
assert out.get('decision') == 'allow', f"expected allow for matching grant, got {out.get('decision')}"
print(f'PASS grant matching for root path with trailing slash')

# Test 50: Grant matching for root path without trailing slash in endpoint
state50 = dict(base_state)
state50['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://x.example.net'}]}}}
state50['grants'] = [{'id': 'grant:1', 'role': 'compute', 'destination': 'https://x.example.net/', 'scope': {'operations': ['read'], 'categories': ['data']}, 'effect': 'allow', 'createdAtRevision': 1}]
out = run_decide(state50, base_call)
assert out.get('decision') == 'allow', f"expected allow for matching grant, got {out.get('decision')}"
print(f'PASS grant matching for root path without trailing slash in endpoint')

# Test 44: No fallback to connection's endpointId
state44 = dict(base_state)
state44['connections'] = {'conn:test': {'head': 1, 'versions': {'1': {'id': 'conn:test', 'revision': 1, 'role': 'compute', 'provider': 'service:test', 'endpointId': 'ep1', 'profile': {'profile': 'p1', 'version': '1'}, 'authorityRef': None, 'routes': [{'kind': 'direct'}], 'selectedRoute': 0, 'secretRef': None, 'label': 'test', 'visibility': 'public'}}}}
state44['providers'] = {'service:test': {'revision': 1, 'value': {'id': 'service:test', 'label': 'Test', 'visibility': 'public', 'roles': ['compute'], 'endpoints': [{'id': 'ep1', 'url': 'https://example.com'}]}}}
test('no fallback to connection endpointId', state44, base_call, 'unavailable', reasons='endpoint-missing')

# Test 45: Connection role mismatch -> treated as no connection selected
state45 = dict(base_state)
state45['connections'] = {'conn:test': {'head': 1, 'versions': {'1': {'id': 'conn:test', 'revision': 1, 'role': 'data-feed', 'provider': 'service:test', 'endpointId': 'ep1', 'profile': {'profile': 'p1', 'version': '1'}, 'authorityRef': None, 'routes': [{'kind': 'direct', 'endpointId': 'ep1'}], 'selectedRoute': 0, 'secretRef': None, 'label': 'test', 'visibility': 'public'}}}}
test('connection role mismatch', state45, base_call, 'local', via='no-connection', destination=None)

# Test 46: Connection capability mismatch -> treated as no connection selected
state46 = dict(base_state)
state46['selected'] = {'compute:speech': {'revision': 1, 'connection': ['conn:test', 1]}}
state46['connections'] = {'conn:test': {'head': 1, 'versions': {'1': {'id': 'conn:test', 'revision': 1, 'role': 'compute', 'capability': 'text', 'provider': 'service:test', 'endpointId': 'ep1', 'profile': {'profile': 'p1', 'version': '1'}, 'authorityRef': None, 'routes': [{'kind': 'direct', 'endpointId': 'ep1'}], 'selectedRoute': 0, 'secretRef': None, 'label': 'test', 'visibility': 'public'}}}}
call46 = {**base_call, 'capability': 'speech'}
test('connection capability mismatch', state46, call46, 'local', via='no-connection', destination=None, capability='speech')

# Test 47: Invalid call - unknown role
test('invalid call unknown role', base_state, {**base_call, 'role': 'unknown'}, 'invalid')

# Test 48: Invalid call - operation not a word
test('invalid call operation not word', base_state, {**base_call, 'operation': 'Read'}, 'invalid')

# Test 49: Invalid call - category not a word
test('invalid call category not word', base_state, {**base_call, 'categories': ['Data']}, 'invalid')

# Test 50: Invalid call - no categories
test('invalid call no categories', base_state, {**base_call, 'categories': []}, 'invalid')

# Test 51: Invalid call - extra keys
test('invalid call extra keys', base_state, {**base_call, 'extra': 'value'}, 'invalid')

print('All tests completed!')