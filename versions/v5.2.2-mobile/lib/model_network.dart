import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';

class ModelNetworkError implements Exception {
  const ModelNetworkError(this.code);

  final String code;
}

class ModelNetwork {
  ModelNetwork({
    Future<Map<Object?, Object?>?> Function(Uri)? routeLookup,
    Future<List<InternetAddress>> Function(String)? dnsLookup,
    Future<ConnectionTask<Socket>> Function(Object, int)? startConnect,
  }) : _routeLookup = routeLookup ?? _systemRoutes,
       _dnsLookup = dnsLookup ?? InternetAddress.lookup,
       _startConnect = startConnect ?? Socket.startConnect;

  static const _channel = MethodChannel('cn.bridgelab.v03mobile/model-network');
  static const _maxProxyHeader = 16 * 1024;
  static const _endOfHeaders = [13, 10, 13, 10];
  static final _tunnelStatus = RegExp(r'^HTTP/1\.[01] 200(?: |$)');
  final Future<Map<Object?, Object?>?> Function(Uri) _routeLookup;
  final Future<List<InternetAddress>> Function(String) _dnsLookup;
  final Future<ConnectionTask<Socket>> Function(Object, int) _startConnect;

  static Future<Map<Object?, Object?>?> _systemRoutes(Uri uri) async {
    if (!Platform.isAndroid) {
      return {
        'routes': [
          {'type': 'direct'},
        ],
        'vpnRoutes': [],
      };
    }
    return _channel.invokeMapMethod<Object?, Object?>(
      'routes',
      '${uri.scheme}://${uri.authority}',
    );
  }

  ConnectionTask<Socket> connect(Uri uri, bool Function() isActive) {
    ConnectionTask<Socket>? tcp;
    Socket? accepted;
    var cancelled = false;

    void checkActive() {
      if (cancelled || !isActive()) throw const ModelNetworkError('timeout');
    }

    Future<Socket> dial(Object target, int port) async {
      checkActive();
      tcp = await _startConnect(target, port);
      if (cancelled || !isActive()) {
        tcp!.cancel();
        checkActive();
      }
      accepted = await tcp!.socket;
      checkActive();
      return accepted!;
    }

    Future<Socket> open() async {
      if (uri.scheme != 'https') throw const ModelNetworkError('config');
      final Map<Object?, Object?>? policy;
      try {
        policy = await _routeLookup(uri);
      } catch (_) {
        throw const ModelNetworkError('proxy');
      }
      checkActive();
      final routes = policy?['routes'];
      final vpnRoutes = policy?['vpnRoutes'];
      if (routes is! List || routes.isEmpty || vpnRoutes is! List) {
        throw const ModelNetworkError('proxy');
      }
      final official = uri.host == 'api.openai.com' && uri.port == 443;
      var failure = const ModelNetworkError('proxy');
      InternetAddress? checkedAddress;

      // Try only the routes selected by Android, in PAC order. All route
      // attempts finish before HttpClient can send a credential or a body.
      for (final route in routes.take(8).whereType<Map>()) {
        final type = route['type'];
        if (type != 'direct' && type != 'http') continue;
        final viaProxy = type == 'http';
        final proxyHost = route['host'];
        final proxyPort = route['port'];
        if (viaProxy &&
            (proxyHost is! String ||
                proxyHost.isEmpty ||
                proxyPort is! int ||
                proxyPort < 1 ||
                proxyPort > 65535)) {
          continue;
        }

        if (!viaProxy || !official) {
          checkedAddress ??= await _resolve(
            uri.host,
            allowFake: official,
            vpnRoutes: vpnRoutes.whereType<Map>(),
          );
        }
        final Socket socket;
        try {
          if (viaProxy) {
            socket = await dial(proxyHost as String, proxyPort as int);
            final target = official ? uri.host : _ipAuthority(checkedAddress!);
            await _proxyTunnel(socket, '$target:${uri.port}');
          } else {
            socket = await dial(checkedAddress!, uri.port);
          }
        } on SocketException {
          accepted?.destroy();
          accepted = null;
          checkActive();
          failure = ModelNetworkError(viaProxy ? 'proxy' : 'network');
          continue;
        } on ModelNetworkError catch (error) {
          accepted?.destroy();
          accepted = null;
          checkActive();
          failure = error;
          continue;
        }

        try {
          // The checked IP or the proxy tunnel is only a transport address.
          // SNI and certificate verification always use the original host.
          final secure = await SecureSocket.secure(socket, host: uri.host);
          accepted = secure;
          checkActive();
          return secure;
        } on TlsException {
          throw const ModelNetworkError('tls');
        } on SocketException {
          throw const ModelNetworkError('network');
        }
      }
      throw failure;
    }

    final secure = open().catchError((Object error, StackTrace trace) {
      accepted?.destroy();
      Error.throwWithStackTrace(error, trace);
    });
    return ConnectionTask.fromSocket(secure, () {
      cancelled = true;
      tcp?.cancel();
      accepted?.destroy();
    });
  }

  Future<InternetAddress> _resolve(
    String host, {
    required bool allowFake,
    required Iterable<Map> vpnRoutes,
  }) async {
    final List<InternetAddress> addresses;
    try {
      final literal = InternetAddress.tryParse(host);
      addresses = literal == null ? await _dnsLookup(host) : [literal];
    } on SocketException {
      throw const ModelNetworkError('dns');
    }
    if (addresses.isEmpty) throw const ModelNetworkError('dns');
    if (addresses.any(
      (address) =>
          !isPublic(address) &&
          !(allowFake &&
              _isFakeIp(address) &&
              _routedByVpn(address, vpnRoutes)),
    )) {
      throw const ModelNetworkError('address_blocked');
    }
    return addresses.firstWhere(
      (address) => address.type == InternetAddressType.IPv4,
      orElse: () => addresses.first,
    );
  }

  static bool _isFakeIp(InternetAddress address) {
    final bytes = address.rawAddress;
    return address.type == InternetAddressType.IPv4 &&
        bytes[0] == 198 &&
        (bytes[1] == 18 || bytes[1] == 19);
  }

  static bool _routedByVpn(InternetAddress address, Iterable<Map> routes) {
    final value = _ipv4Integer(address);
    var bestBits = -1;
    var allowed = false;
    for (final route in routes) {
      final destination = route['destination'];
      if (destination is! String) continue;
      final parts = destination.split('/');
      if (parts.length != 2) continue;
      final prefix = InternetAddress.tryParse(parts[0]);
      final bits = int.tryParse(parts[1]);
      if (prefix?.type != InternetAddressType.IPv4 ||
          bits == null ||
          bits < bestBits ||
          bits < 0 ||
          bits > 32) {
        continue;
      }
      if (value >> (32 - bits) == _ipv4Integer(prefix!) >> (32 - bits)) {
        final unicast = route['unicast'] == true;
        allowed = unicast && (bits > bestBits || allowed);
        bestBits = bits;
      }
    }
    return allowed;
  }

  static int _ipv4Integer(InternetAddress address) =>
      address.rawAddress.fold(0, (bits, byte) => (bits << 8) | byte);

  static String _ipAuthority(InternetAddress address) =>
      address.type == InternetAddressType.IPv6
      ? '[${address.address}]'
      : address.address;

  static Future<void> _proxyTunnel(Socket socket, String authority) async {
    final response = Completer<void>();
    final header = <int>[];
    var end = 0;
    late final StreamSubscription<List<int>> subscription;
    subscription = socket.listen(
      (chunk) {
        for (var index = 0; index < chunk.length; index++) {
          final byte = chunk[index];
          header.add(byte);
          if (header.length > _maxProxyHeader) break;
          end = byte == _endOfHeaders[end]
              ? end + 1
              : (byte == _endOfHeaders.first ? 1 : 0);
          if (end == _endOfHeaders.length) {
            final status = latin1.decode(header).split('\r\n').first;
            subscription.pause();
            if (_tunnelStatus.hasMatch(status) && index == chunk.length - 1) {
              response.complete();
            } else {
              response.completeError(const ModelNetworkError('proxy'));
            }
            return;
          }
        }
        if (header.length > _maxProxyHeader) {
          subscription.pause();
          response.completeError(const ModelNetworkError('proxy'));
        }
      },
      onError: (Object _) {
        if (!response.isCompleted) {
          response.completeError(const ModelNetworkError('proxy'));
        }
      },
      onDone: () {
        if (!response.isCompleted) {
          response.completeError(const ModelNetworkError('proxy'));
        }
      },
    );
    socket.add(
      ascii.encode('CONNECT $authority HTTP/1.1\r\nHost: $authority\r\n\r\n'),
    );
    await response.future;
  }

  static bool isPublic(InternetAddress address) {
    final bytes = address.rawAddress;
    if (address.type == InternetAddressType.IPv4) {
      final a = bytes[0];
      final b = bytes[1];
      final c = bytes[2];
      return a > 0 &&
          a < 224 &&
          a != 10 &&
          a != 127 &&
          !(a == 100 && b >= 64 && b <= 127) &&
          !(a == 169 && b == 254) &&
          !(a == 172 && b >= 16 && b <= 31) &&
          !(a == 192 && (b == 168 || (b == 0 && (c == 0 || c == 2)))) &&
          !(a == 198 && (b == 18 || b == 19 || (b == 51 && c == 100))) &&
          !(a == 203 && b == 0 && c == 113);
    }
    // Global unicast only. Reject transition and reserved documentation ranges.
    return bytes[0] >= 0x20 &&
        bytes[0] < 0x40 &&
        !(bytes[0] == 0x20 && bytes[1] == 0x02) &&
        !(bytes[0] == 0x20 &&
            bytes[1] == 0x01 &&
            (bytes[2] < 2 || (bytes[2] == 0x0d && bytes[3] == 0xb8)));
  }
}
