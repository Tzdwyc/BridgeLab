import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:bridgelab_v03_mobile/model_network.dart';
import 'package:flutter_test/flutter_test.dart';

const official = 'https://api.openai.com/v1/chat/completions';
const direct = {'type': 'direct'};
const fakeRoute = {'destination': '198.18.0.0/15', 'unicast': true};

Map<Object?, Object?> policy(
  List<Map<String, Object>> routes, [
  List<Map<String, Object>> vpn = const [],
]) => {'routes': routes, 'vpnRoutes': vpn};

Matcher errorCode(String code) =>
    isA<ModelNetworkError>().having((error) => error.code, 'code', code);

void main() {
  test(
    'only the exact official HTTPS endpoint can use a VPN Fake-IP',
    () async {
      final dials = <(String, int)>[];
      var networkPolicy = policy([direct], [fakeRoute]);
      var addresses = [InternetAddress('198.19.12.34')];
      final network = ModelNetwork(
        routeLookup: (_) async => networkPolicy,
        dnsLookup: (_) async => addresses,
        startConnect: (target, port) async {
          dials.add(((target as InternetAddress).address, port));
          throw const SocketException('fixture terminated before TCP');
        },
      );
      Future<Socket> connect(String url) =>
          network.connect(Uri.parse(url), () => true).socket;

      await expectLater(connect(official), throwsA(errorCode('network')));
      expect(dials, [('198.19.12.34', 443)]);
      dials.clear();

      for (final url in [
        'https://api.other.com/v1/chat/completions',
        'https://api.openai.com:8443/v1/chat/completions',
        'https://api.openai.com./v1/chat/completions',
      ]) {
        await expectLater(connect(url), throwsA(errorCode('address_blocked')));
      }
      await expectLater(
        connect('http://api.openai.com/v1/chat/completions'),
        throwsA(errorCode('config')),
      );
      networkPolicy = policy([direct]);
      await expectLater(
        connect(official),
        throwsA(errorCode('address_blocked')),
      );
      networkPolicy = policy(
        [direct],
        [
          fakeRoute,
          {'destination': '198.19.0.0/16', 'unicast': false},
        ],
      );
      await expectLater(
        connect(official),
        throwsA(errorCode('address_blocked')),
      );
      networkPolicy = policy([direct], [fakeRoute]);
      addresses = [
        InternetAddress('198.19.12.34'),
        InternetAddress('10.0.0.1'),
      ];
      await expectLater(
        connect(official),
        throwsA(errorCode('address_blocked')),
      );
      addresses = [];
      await expectLater(connect(official), throwsA(errorCode('dns')));
      expect(dials, isEmpty);
    },
  );

  test(
    'uses CONNECT before TLS and pins generic proxy targets to checked IPs',
    () async {
      final listener = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(listener.close);
      final connects = <String>[];
      final hello = Completer<List<int>>();
      listener.listen((socket) {
        var established = false;
        final header = StringBuffer();
        socket.listen((chunk) {
          if (established) {
            hello.complete(chunk);
            socket.destroy();
            return;
          }
          header.write(ascii.decode(chunk));
          if (!header.toString().endsWith('\r\n\r\n')) return;
          connects.add(header.toString());
          if (connects.length == 1) {
            established = true;
            socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          } else {
            socket.write('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
            unawaited(socket.close());
          }
        });
      });

      final dns = <String>[];
      final network = ModelNetwork(
        routeLookup: (_) async => policy([
          {'type': 'unsupported'},
          {'type': 'http', 'host': '127.0.0.1', 'port': listener.port},
        ]),
        dnsLookup: (host) async {
          dns.add(host);
          return [
            InternetAddress(host == 'api.private.com' ? '10.1.2.3' : '8.8.8.8'),
          ];
        },
      );

      Future<Socket> connect(String url) => network
          .connect(Uri.parse(url), () => true)
          .socket
          .timeout(const Duration(seconds: 2));

      await expectLater(connect(official), throwsA(errorCode('tls')));
      expect(dns, isEmpty);
      final tlsHello = await hello.future.timeout(const Duration(seconds: 2));
      expect(tlsHello.first, 22);
      expect(latin1.decode(tlsHello), contains('api.openai.com'));
      await expectLater(
        connect('https://api.public.com/v1/chat/completions'),
        throwsA(errorCode('proxy')),
      );
      await expectLater(
        connect('https://api.private.com/v1/chat/completions'),
        throwsA(errorCode('address_blocked')),
      );
      expect(dns, ['api.public.com', 'api.private.com']);
      expect(connects, [
        'CONNECT api.openai.com:443 HTTP/1.1\r\nHost: api.openai.com:443\r\n\r\n',
        'CONNECT 8.8.8.8:443 HTTP/1.1\r\nHost: 8.8.8.8:443\r\n\r\n',
      ]);
    },
  );
}
