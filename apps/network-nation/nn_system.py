"""Read-only Windows network evidence. No network packets or configuration writes."""
import datetime
import ipaddress
import json
import os
import socket
import subprocess
import sys
import time

IS_WINDOWS = sys.platform == 'win32'


def ipv4(value):
    value = str(value)
    address = ipaddress.IPv4Address(value)
    if address.is_unspecified or address.is_multicast or value == '255.255.255.255':
        raise ValueError('Use an explicit unicast IPv4 address')
    return str(address)


def powershell(script, timeout=12):
    if not IS_WINDOWS:
        raise OSError('Windows network evidence is unavailable on this OS')
    result = subprocess.run(
        ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command',
         "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; " + script],
        capture_output=True, timeout=timeout, creationflags=0x08000000)
    if result.returncode:
        raise OSError(result.stderr.decode('utf-8', 'replace').strip()[:1000])
    return json.loads(result.stdout.decode('utf-8-sig'))


def inspect_network():
    result = {'captured_at': datetime.datetime.now().astimezone().isoformat(),
              'hostname': socket.gethostname(), 'available': False, 'errors': [],
              'adapters': [], 'addresses': [], 'interfaces': [], 'routes': [], 'counters': {}}
    try:
        data = powershell("""
        [pscustomobject]@{
          adapters=@(Get-NetAdapter | Select-Object Name,InterfaceDescription,ifIndex,
            @{n='Status';e={$_.Status.ToString()}},LinkSpeed,HardwareInterface,InterfaceGuid,MacAddress,
            @{n='Media';e={$_.PhysicalMediaType.ToString()}});
          addresses=@(Get-NetIPAddress -AddressFamily IPv4 | Select-Object InterfaceAlias,
            InterfaceIndex,IPAddress,PrefixLength,@{n='AddressState';e={$_.AddressState.ToString()}});
          interfaces=@(Get-NetIPInterface -AddressFamily IPv4 | Select-Object InterfaceIndex,
            InterfaceMetric,@{n='ConnectionState';e={$_.ConnectionState.ToString()}},
            @{n='WeakHostSend';e={$_.WeakHostSend.ToString()}},
            @{n='WeakHostReceive';e={$_.WeakHostReceive.ToString()}});
          routes=@(Get-NetRoute -AddressFamily IPv4 | Select-Object InterfaceIndex,
            DestinationPrefix,NextHop,RouteMetric);
          statistics=@(Get-NetAdapterStatistics | Select-Object Name,ReceivedBytes,SentBytes)
        } | ConvertTo-Json -Depth 6 -Compress
        """)
        result.update(data)
        result['counters'] = {r['Name']: {'rx': int(r['ReceivedBytes']), 'tx': int(r['SentBytes'])}
                              for r in result.pop('statistics')}
        result['available'] = True
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        result['errors'].append(str(exc))
    return result


def describe_paths(inventory):
    adapters = {a['ifIndex']: a for a in inventory['adapters']}
    interfaces = {i['InterfaceIndex']: i for i in inventory['interfaces']}
    defaults = [r for r in inventory['routes'] if r['DestinationPrefix'] == '0.0.0.0/0']
    best = min(defaults, key=lambda r: r['RouteMetric'] +
               interfaces.get(r['InterfaceIndex'], {}).get('InterfaceMetric', 9999), default={})
    rows = []
    for addr in inventory['addresses']:
        index, source = addr['InterfaceIndex'], addr['IPAddress']
        adapter = adapters.get(index, {})
        interface = interfaces.get(index, {})
        loopback = source.startswith('127.')
        physical = adapter.get('HardwareInterface') is True
        media = adapter.get('Media', '')
        kind = ('loopback' if loopback else 'wireless' if physical and '802.11' in media
                else 'wired' if physical and '802.3' in media else 'virtual' if adapter else 'unknown')
        connected = interface.get('ConnectionState') == 'Connected' and (loopback or adapter.get('Status') == 'Up')
        rows.append({'address': source, 'interface': addr['InterfaceAlias'], 'if_index': index,
                     'kind': kind, 'physical': physical, 'connected': connected,
                     'status': adapter.get('Status', 'Up' if loopback else 'Unknown'),
                     'link_speed': adapter.get('LinkSpeed'), 'prefix_length': addr['PrefixLength'],
                     'address_state': addr['AddressState'], 'interface_metric': interface.get('InterfaceMetric'),
                     'weak_host_send': interface.get('WeakHostSend'),
                     'weak_host_receive': interface.get('WeakHostReceive'),
                     'default_route': index == best.get('InterfaceIndex'),
                     'link_local': source.startswith('169.254.'),
                     'route_status': 'UNPROVEN until an explicit destination is checked'})
    if not any(p['address'] == '127.0.0.1' for p in rows):
        rows.append({'address': '127.0.0.1', 'interface': 'Loopback', 'if_index': 1 if IS_WINDOWS else None,
                     'kind': 'loopback', 'physical': False, 'connected': True,
                     'status': 'Up', 'default_route': False, 'link_local': False})
    return sorted(rows, key=lambda p: (not p['physical'], not p['connected'], p['address']))


def route_for(source, destination):
    # These are validated IPv4 literals, never shell text or DNS names.
    source, destination = ipv4(source), ipv4(destination)
    try:
        route = powershell("$r=@(Find-NetRoute -RemoteIPAddress '%s' -LocalIPAddress '%s'); "
                           "$r | Select-Object InterfaceIndex,InterfaceAlias,IPAddress,DestinationPrefix,"
                           "NextHop,RouteMetric | ConvertTo-Json -Compress" % (destination, source))
        rows = route if isinstance(route, list) else [route]
        indices = sorted({r['InterfaceIndex'] for r in rows if r and r.get('InterfaceIndex') is not None})
        return {'available': len(indices) == 1, 'interface_index': indices[0] if len(indices) == 1 else None,
                'source': source, 'destination': destination, 'records': rows,
                'method': 'Find-NetRoute -LocalIPAddress (route prediction; not packet capture)'}
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        return {'available': False, 'source': source, 'destination': destination, 'error': str(exc)}


def counter_delta(before, after):
    return {name: {'rx': now['rx'] - before[name]['rx'], 'tx': now['tx'] - before[name]['tx']}
            for name, now in after.items() if name in before}


def physical_verdict(result):
    """Fail closed: counters alone, IP addresses and loopback never establish dual paths."""
    def verdict(status, detail, eligible=None):
        return {'status': status, 'verdict': {'DUAL PATH PROVEN': 'confirmed',
                'SINGLE PATH ONLY': 'single', 'TEST FAILED': 'failed'}.get(status, 'unavailable'),
                'detail': detail, 'qualified_paths': eligible or [],
                'scope': 'Endpoint NIC diversity; no claim of independent upstream links or bandwidth aggregation.'}
    if not result['success']:
        return verdict('TEST FAILED', 'Transfer incomplete, cancelled, timed out, or integrity check failed.')
    if result['loopback']:
        return verdict('NOT YET VERIFIED', 'Loopback/local-host test. No physical-path claim is possible.')
    eligible, observed_indices, peer_indices, peer_ids = [], set(), set(), set()
    for key, p in result['paths'].items():
        if not p['bytes']:
            continue
        local = p['adapter']
        route, end_route = p.get('route_before', {}), p.get('route_after', {})
        connections = p.get('connections', [])
        intended = p['intended_interface_index']
        if connections and all(c.get('constraint_index') == intended and c.get('constraint_verified') for c in connections):
            observed_indices.add(intended)
        peer = p.get('peer_before') or {}
        after_peer = p.get('peer_after') or {}
        endpoint = peer.get('endpoint') or {}
        remote = endpoint.get('adapter') or {}
        final_local = p.get('adapter_after') or {}
        final_remote = (after_peer.get('endpoint') or {}).get('adapter') or {}
        local_delta = result['adapter_counters_delta'].get(local.get('interface'), {})
        remote_delta = counter_delta(peer.get('counters', {}), after_peer.get('counters', {})).get(remote.get('interface'), {})
        endpoints_ok = connections and all(c.get('remote_endpoint') == [p['destination'], p['port']]
            and c.get('local_endpoint', [None])[0] == p['source']
            and c.get('server_source') == p['source'] and c.get('server_destination') == p['destination']
            and c.get('server_interface_index') == remote.get('if_index')
            and c.get('server_id') == peer.get('server_id') for c in connections)
        checks = {
            'local_physical_up': local.get('physical') is True and local.get('connected') is True,
            'remote_physical_up': remote.get('physical') is True and remote.get('connected') is True,
            'strong_host_local': local.get('weak_host_send') == 'Disabled' and local.get('weak_host_receive') == 'Disabled',
            'strong_host_remote': remote.get('weak_host_send') == 'Disabled' and remote.get('weak_host_receive') == 'Disabled',
            'local_identity_stable': final_local.get('if_index') == local.get('if_index') == intended and final_local.get('physical') is True and final_local.get('connected') is True and final_local.get('weak_host_send') == 'Disabled' and final_local.get('weak_host_receive') == 'Disabled',
            'remote_identity_stable': final_remote.get('if_index') == remote.get('if_index') and final_remote.get('physical') is True and final_remote.get('connected') is True and final_remote.get('weak_host_send') == 'Disabled' and final_remote.get('weak_host_receive') == 'Disabled',
            'stable_route': bool(route.get('available') and end_route.get('available') and
                                 route.get('interface_index') == end_route.get('interface_index') == intended),
            'socket_constraint': bool(connections) and all(c.get('constraint_verified') and c.get('constraint_index') == intended for c in connections),
            'endpoint_receipts': bool(endpoints_ok),
            'peer_continuity': bool(peer.get('server_id')) and peer.get('server_id') == after_peer.get('server_id'),
            'local_rx_counters': local_delta.get('rx', -1) >= p['bytes'] * .90 and local_delta.get('tx', -1) >= 0,
            'peer_tx_counters': remote_delta.get('tx', -1) >= p['bytes'] * .90 and remote_delta.get('rx', -1) >= 0,
        }
        p['physical_checks'] = checks
        p['peer_adapter_counters_delta'] = remote_delta
        p['observed_physical_interface'] = local.get('interface') if all(checks.values()) else None
        if all(checks.values()):
            eligible.append(key)
            peer_indices.add(remote['if_index'])
            peer_ids.add(peer['server_id'])
    if len(eligible) >= 2 and len({result['paths'][p]['intended_interface_index'] for p in eligible}) >= 2 and len(peer_indices) >= 2 and len(peer_ids) == 1:
        return verdict('DUAL PATH PROVEN', 'Distinct physical NICs at both endpoints, stable routes, read-back socket constraints, matching endpoint receipts and payload-sized adapter traffic corroborate this run.', eligible)
    if observed_indices and len(observed_indices) == 1:
        return verdict('SINGLE PATH ONLY', 'All completed streams were constrained to one local interface. This is not dual-path transfer.', eligible)
    return verdict('NOT YET VERIFIED', 'Application streams completed; evidence does not establish two distinct physical paths. Inspect each physical_checks field.', eligible)
