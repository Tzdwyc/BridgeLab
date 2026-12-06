import 'dart:convert';
import 'dart:io';

import 'package:bridgelab_v03_mobile/model_connector.dart';
import 'package:flutter_test/flutter_test.dart';

class MemoryVault extends ModelVault {
  String? value;
  String? testedBinding;
  String? testedModels;

  @override
  Future<String?> load() async => value;

  @override
  Future<void> save(String settings) async => value = settings;

  @override
  Future<void> clear() async {
    value = null;
    await clearTested();
  }

  @override
  Future<String?> loadTested(String binding) async =>
      binding == testedBinding ? testedModels : null;
  @override
  Future<void> saveTested(String binding, String models) async {
    testedBinding = binding;
    testedModels = models;
  }

  @override
  Future<void> clearTested() async {
    testedBinding = null;
    testedModels = null;
  }
}

void main() {
  test(
    'protects model routes and binds remembered key to its endpoint',
    () async {
      final vault = MemoryVault();
      final model = ModelConnector(vault: vault);
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      final origin = 'http://127.0.0.1:${server.port}';
      server.listen((request) => model.serve(request, origin));
      final client = HttpClient();
      addTearDown(() async {
        client.close(force: true);
        model.close();
        await server.close(force: true);
      });

      Future<(HttpClientResponse, Map)> post(
        String route, {
        String? session,
        String? requestOrigin,
        String? host,
        Map payload = const {},
      }) async {
        final request = await client.postUrl(
          Uri.parse('$origin/api/model/$route'),
        );
        request.headers
          ..contentType = ContentType.json
          ..set('origin', requestOrigin ?? origin);
        if (host != null) request.headers.set(HttpHeaders.hostHeader, host);
        if (session != null) {
          request.headers.set('X-BridgeLab-Model-Session', session);
        }
        request.write(jsonEncode(payload));
        final response = await request.close();
        return (
          response,
          jsonDecode(await utf8.decoder.bind(response).join()) as Map,
        );
      }

      final (crossOrigin, _) = await post(
        'status',
        requestOrigin: 'https://outside.invalid',
      );
      expect(crossOrigin.statusCode, HttpStatus.forbidden);
      expect(crossOrigin.headers.value('access-control-allow-origin'), isNull);
      final (wrongHost, _) = await post('status', host: 'outside.invalid');
      expect(wrongHost.statusCode, HttpStatus.forbidden);
      final (untrusted, _) = await post('clear');
      expect(untrusted.statusCode, HttpStatus.unauthorized);
      final (untrustedList, _) = await post('models');
      expect(untrustedList.statusCode, HttpStatus.unauthorized);

      const dummy = 'dummy-model-key-0123456789';
      const legacy = {
        'baseUrl': 'https://example.com/v1',
        'model': 'bridge-test',
        'key': dummy,
      };
      vault.value = jsonEncode(legacy);
      final (status, initial) = await post('status');
      expect(status.headers.value(HttpHeaders.cacheControlHeader), 'no-store');
      expect(initial['config']['hasKey'], true);
      expect(initial['config']['reasoningEffort'], 'high');
      expect(initial['config']['reasoningApplies'], false);
      expect(vault.value, jsonEncode(legacy));
      var session = initial['session'] as String;

      final (_, configured) = await post(
        'config',
        session: session,
        payload: {
          'baseUrl': 'https://example.com/v1/chat/completions/',
          'model': 'bridge-test',
          'remember': true,
          'reasoningEffort': 'medium',
        },
      );
      expect(configured['config'], {
        'baseUrl': 'https://example.com/v1/chat/completions',
        'model': 'bridge-test',
        'hasKey': true,
        'remember': true,
        'reasoningEffort': 'medium',
        'reasoningApplies': false,
      });
      expect(jsonEncode(configured), isNot(contains(dummy)));
      expect(vault.value, contains(dummy));
      expect(jsonDecode(vault.value!)['reasoningEffort'], 'medium');

      final (_, invalidEffort) = await post(
        'config',
        session: session,
        payload: {...legacy, 'remember': true, 'reasoningEffort': 'xhigh'},
      );
      expect(invalidEffort, {'ok': false, 'code': 'config'});
      expect(jsonDecode(vault.value!)['reasoningEffort'], 'medium');

      model.close();
      final (stale, _) = await post('test', session: session);
      expect(stale.statusCode, HttpStatus.unauthorized);
      final (_, restored) = await post('status');
      expect(restored['config'], configured['config']);
      session = restored['session'] as String;

      final (_, sameEndpoint) = await post(
        'config',
        session: session,
        payload: {
          'baseUrl': 'https://example.com/v1',
          'model': 'renamed',
          'remember': false,
        },
      );
      expect(sameEndpoint['config']['hasKey'], true);
      expect(vault.value, isNull);

      final (_, changed) = await post(
        'config',
        session: session,
        payload: {
          'baseUrl': 'https://example.com/v2',
          'model': 'renamed',
          'remember': true,
        },
      );
      expect(changed['config']['hasKey'], false);
      expect(changed['config']['remember'], false);
      final (_, cleared) = await post('clear', session: session);
      expect(cleared['config']['hasKey'], false);
      model.close();
      final (_, cleanRestore) = await post('status');
      expect(cleanRestore['config']['hasKey'], false);
    },
  );

  test(
    'refuses insecure endpoints, embedded credentials, and private addresses',
    () async {
      final model = ModelConnector(vault: MemoryVault());
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      final origin = 'http://127.0.0.1:${server.port}';
      server.listen((request) => model.serve(request, origin));
      final client = HttpClient();
      addTearDown(() async {
        client.close(force: true);
        model.close();
        await server.close(force: true);
      });

      String? session;
      Future<Map> post(String route, [Map payload = const {}]) async {
        final request = await client.postUrl(
          Uri.parse('$origin/api/model/$route'),
        );
        request.headers
          ..contentType = ContentType.json
          ..set('origin', origin);
        if (session != null) {
          request.headers.set('X-BridgeLab-Model-Session', session);
        }
        request.write(jsonEncode(payload));
        return jsonDecode(await utf8.decoder.bind(await request.close()).join())
            as Map;
      }

      session = (await post('status'))['session'] as String;
      final settings = {
        'model': 'bridge-test',
        'key': 'dummy-key',
        'remember': false,
      };
      for (final url in [
        'http://example.com/v1',
        'https://user:pass@example.com/v1',
        'https://example.com/v1#fragment',
        'https://example.com/v1?query',
        'https://127.0.0.1:9',
        'https://provider.local/v1',
      ]) {
        expect(await post('config', {...settings, 'baseUrl': url}), {
          'ok': false,
          'code': 'config',
        });
      }

      expect(await post('test', {'messages': []}), {
        'ok': false,
        'code': 'invalid',
      });
      expect(await post('test'), {'ok': false, 'code': 'config'});
    },
  );
}
