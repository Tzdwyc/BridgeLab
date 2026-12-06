import 'dart:convert';
import 'dart:io';

import 'package:bridgelab_v03_mobile/local_asset_server.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test(
    'serves JavaScript modules and WASM with WebView-compatible MIME types',
    () {
      expect(
        LocalAssetServer.contentTypeForPath('assets/app.mjs').mimeType,
        'application/javascript',
      );
      expect(
        LocalAssetServer.contentTypeForPath('assets/worker.js').mimeType,
        'application/javascript',
      );
      expect(
        LocalAssetServer.contentTypeForPath('assets/dds.wasm').mimeType,
        'application/wasm',
      );
      expect(
        LocalAssetServer.contentTypeForPath('index.html').mimeType,
        'text/html',
      );
    },
  );

  test(
    'serves a non-cacheable same-origin POST startup and can retry',
    () async {
      final server = LocalAssetServer();
      addTearDown(server.close);
      final client = HttpClient();
      addTearDown(client.close);
      final entry = await server.start('index-test.js');
      expect(await server.start('index-test.js'), entry);
      final path = entry.replace(path: LocalAssetServer.bootstrapPath);

      final request = await client.postUrl(path);
      final response = await request.close();
      expect(response.statusCode, HttpStatus.ok);
      expect(
        response.headers.value(HttpHeaders.cacheControlHeader),
        'no-store',
      );
      final csp = response.headers.value('Content-Security-Policy')!;
      final body = await utf8.decoder.bind(response).join();
      final nonce = RegExp(
        r'<script nonce="([^"]+)">',
      ).firstMatch(body)!.group(1);
      expect(csp, contains("script-src 'nonce-$nonce'"));
      expect(body, contains('index-test.js'));
      expect(body, contains(entry.toString()));

      final unsupported = await client.openUrl('PUT', path);
      final rejected = await unsupported.close();
      expect(rejected.statusCode, HttpStatus.methodNotAllowed);
      await rejected.drain<void>();
    },
  );
}
