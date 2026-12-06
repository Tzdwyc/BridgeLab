import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import 'diagnostics.dart';
import 'lan_relay.dart';
import 'model_connector.dart';

/// Serves the bundled BridgeLab build from a stable loopback-only origin.
class LocalAssetServer {
  static const int port = 51893;
  static const String origin = 'http://127.0.0.1:$port';
  static const String bootstrapPath = '/native-bootstrap.html';
  static final Uri _entry = Uri.parse('$origin/index.html');
  HttpServer? _server;
  String? _expectedBundle;
  final _lan = LanRelay();
  final _model = ModelConnector();

  Future<Uri> start([String? expectedBundle]) async {
    _expectedBundle = expectedBundle ?? _expectedBundle;
    if (_server == null) {
      _server = await HttpServer.bind(
        InternetAddress.loopbackIPv4,
        port,
        shared: false,
      );
      unawaited(_server!.forEach(_serve));
    }
    return _entry;
  }

  Future<void> stopLan() => _lan.stop();

  Future<void> close() async {
    _model.close();
    await _lan.stop();
    await _server?.close(force: true);
    _server = null;
    _expectedBundle = null;
  }

  Future<void> _serve(HttpRequest request) async {
    if (request.uri.path.startsWith('/api/model/')) {
      await _model.serve(request, origin);
      return;
    }
    if (request.uri.path.startsWith('/api/lan/')) {
      await _lan.serveLocal(request, origin);
      return;
    }
    final response = request.response;
    final expectedBundle = _expectedBundle;
    if (request.uri.path == bootstrapPath &&
        request.method == 'POST' &&
        expectedBundle != null) {
      final random = Random.secure();
      final nonce = base64Encode(List.generate(16, (_) => random.nextInt(256)));
      response.headers
        ..contentType = ContentType.html
        ..set(HttpHeaders.cacheControlHeader, 'no-store')
        ..set('X-Content-Type-Options', 'nosniff')
        ..set(
          'Content-Security-Policy',
          "default-src 'none'; script-src 'nonce-$nonce'; frame-ancestors 'none'; base-uri 'none'",
        );
      response.write(packagedStartupDocument(_entry, expectedBundle, nonce));
      await response.close();
      return;
    }
    response.headers
      ..set(HttpHeaders.cacheControlHeader, 'no-cache')
      ..set('X-Content-Type-Options', 'nosniff')
      ..set(
        'Content-Security-Policy',
        "default-src 'self' blob: data:; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'",
      );

    if (request.method != 'GET' && request.method != 'HEAD') {
      response.statusCode = HttpStatus.methodNotAllowed;
      await response.close();
      return;
    }

    var path = request.uri.path;
    if (path == '/' || path.isEmpty) path = '/index.html';
    final normalized = Uri.decodeComponent(path.substring(1));
    if (normalized.contains('..') || normalized.contains('\\')) {
      response.statusCode = HttpStatus.badRequest;
      await response.close();
      return;
    }

    try {
      final data = await rootBundle.load('assets/www/$normalized');
      response.headers.contentType = contentTypeForPath(normalized);
      response.contentLength = data.lengthInBytes;
      if (request.method == 'GET') {
        response.add(
          data.buffer.asUint8List(data.offsetInBytes, data.lengthInBytes),
        );
      }
    } on FlutterError {
      response.statusCode = HttpStatus.notFound;
      response.headers.contentType = ContentType.html;
      response.add(
        utf8.encode(
          '<!doctype html><meta charset="utf-8"><title>未找到资源</title><h1>BridgeLab 资源不完整</h1>',
        ),
      );
    } finally {
      await response.close();
    }
  }

  static ContentType contentTypeForPath(String path) {
    final extension = path.split('.').last.toLowerCase();
    return switch (extension) {
      'html' => ContentType.html,
      'js' ||
      'mjs' => ContentType('application', 'javascript', charset: 'utf-8'),
      'css' => ContentType('text', 'css', charset: 'utf-8'),
      'json' ||
      'webmanifest' => ContentType('application', 'json', charset: 'utf-8'),
      'svg' => ContentType('image', 'svg+xml'),
      'png' => ContentType('image', 'png'),
      'jpg' || 'jpeg' => ContentType('image', 'jpeg'),
      'webp' => ContentType('image', 'webp'),
      'wasm' => ContentType('application', 'wasm'),
      'woff2' => ContentType('font', 'woff2'),
      _ => ContentType.binary,
    };
  }
}
