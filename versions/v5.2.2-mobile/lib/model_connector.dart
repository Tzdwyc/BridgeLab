import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data' show BytesBuilder;

import 'package:flutter/services.dart';

import 'model_network.dart';

class ModelConfig {
  const ModelConfig({
    this.baseUrl = '',
    this.model = '',
    this.key = '',
    this.remember = false,
    this.reasoningEffort = 'high',
  });

  static final _reasoningModels = RegExp(
    r'^(?:gpt-[56](?:\.\d+)?(?:-(?:mini|nano|luna|terra|sol|astra))?|o(?:1|3|4)(?:-mini)?)(?:-\d{4}-\d{2}-\d{2})?$',
    caseSensitive: false,
  );

  final String baseUrl;
  final String model;
  final String key;
  final bool remember;
  final String reasoningEffort;

  bool get reasoningApplies {
    final endpoint = Uri.tryParse(baseUrl);
    return endpoint?.scheme == 'https' &&
        endpoint?.host == 'api.openai.com' &&
        endpoint?.port == 443 &&
        _reasoningModels.hasMatch(model);
  }

  Map<String, Object> get publicSettings => {
    'baseUrl': baseUrl,
    'model': model,
    'hasKey': key.isNotEmpty,
    'remember': remember,
    'reasoningEffort': reasoningEffort,
    'reasoningApplies': reasoningApplies,
  };

  Map<String, Object> get storedSettings => {
    'baseUrl': baseUrl,
    'model': model,
    'key': key,
    'reasoningEffort': reasoningEffort,
  };
}

class ModelVault {
  static const _channel = MethodChannel('cn.bridgelab.v03mobile/model-vault');

  Future<String?> load() => _channel.invokeMethod<String>('load');
  Future<void> save(String value) => _channel.invokeMethod<void>('save', value);
  Future<void> clear() => _channel.invokeMethod<void>('clear');
  Future<String?> loadTested(String binding) =>
      _channel.invokeMethod<String>('loadTested', binding);
  Future<void> saveTested(String binding, String models) => _channel
      .invokeMethod<void>('saveTested', {'binding': binding, 'models': models});
  Future<void> clearTested() => _channel.invokeMethod<void>('clearTested');
}

class _ModelError implements Exception {
  const _ModelError(this.code);
  final String code;
}

class ModelConnector {
  ModelConnector({
    ModelVault? vault,
    HttpClient Function()? clientFactory,
    ModelNetwork? network,
  }) : _vault = vault ?? ModelVault(),
       _clientFactory = clientFactory ?? HttpClient.new,
       _network = network ?? ModelNetwork();

  static const _sessionHeader = 'X-BridgeLab-Model-Session';
  static const _completionSuffix = '/chat/completions';
  static const _maxInput = 64 * 1024;
  static const _maxOutput = 128 * 1024;
  static const _maxProviderError = 32 * 1024;
  static const _maxRobotOutput = 32 * 1024 * 1024;
  static const _robotOutputTokens = 200000;
  static final _openAI128kOutputModels = RegExp(
    r'^gpt-6\.2-(?:sol|astra)(?:-\d{4}-\d{2}-\d{2})?$',
    caseSensitive: false,
  );
  static const _maxModels = 512;
  static const _maxTestedModels = _maxModels;
  static final _modelId = RegExp(r'^[A-Za-z0-9][A-Za-z0-9._:/@+\-]{0,255}$');
  static const _deadline = Duration(seconds: 15);
  static const _decisionDeadline = Duration(seconds: 30);
  static const _contextErrorStatuses = {400, 413, 422};
  static const _contextErrorCodes = {
    'context_length_exceeded',
    'context_window_exceeded',
    'max_context_length_exceeded',
    '1261',
  };
  static const _outputErrorCodes = {
    'max_tokens_exceeded',
    'invalid_max_tokens',
    'max_tokens_out_of_range',
    'max_completion_tokens_exceeded',
    'model_output_limit',
  };
  static const _streamErrorCodes = {
    'stream_required',
    'streaming_required',
    'model_stream_required',
  };
  static const _unavailableCodes = {
    'model_not_found',
    'model_unavailable',
    'model_not_available',
    'invalid_model',
    'model_not_supported',
    'model_deprecated',
    'modelnotfound',
    'model_access_denied',
    '1211',
  };
  static const _routes = {
    'status',
    'config',
    'clear',
    'models',
    'test',
    'decide',
  };
  final ModelVault _vault;
  final HttpClient Function() _clientFactory;
  final ModelNetwork _network;
  final _random = Random.secure();
  final _clients = <HttpClient>{};
  final _outputCeilings = <(Uri, String), int>{};
  late String _session = _newSession();
  ModelConfig _config = const ModelConfig();
  List<String> _testedModels = const [];
  Future<void>? _restoring;
  int _generation = 0;
  bool _saving = false;

  String _newSession() =>
      base64UrlEncode(List.generate(32, (_) => _random.nextInt(256)));

  Future<void> _restore() async {
    final generation = _generation;
    try {
      final saved = await _vault.load();
      if (generation != _generation) return;
      if (saved != null) {
        final parsed = jsonDecode(saved);
        if (parsed is Map<String, dynamic>) {
          _config = _readConfig({...parsed, 'remember': true});
          if (_config.key.isEmpty) return;
          final config = _config;
          final stored = await _vault.loadTested(_connectionBinding(config));
          if (generation != _generation || !identical(_config, config)) return;
          final models = stored == null ? null : jsonDecode(stored);
          if (models is List) {
            _testedModels = models
                .whereType<String>()
                .where((model) => _selectableModel(model, config.key))
                .toSet()
                .take(_maxTestedModels)
                .toList();
          }
        }
      }
    } catch (_) {
      // Losing access to a device key leaves the optional connector unconfigured.
    }
  }

  void close() {
    _generation++;
    _closeRequests();
    _config = const ModelConfig();
    _testedModels = const [];
    _outputCeilings.clear();
    _session = _newSession();
    _restoring = null;
  }

  void _closeRequests() {
    for (final client in _clients) {
      client.close(force: true);
    }
    _clients.clear();
  }

  Future<void> serve(HttpRequest request, String origin) async {
    final response = request.response;
    response.headers
      ..contentType = ContentType.json
      ..set(HttpHeaders.cacheControlHeader, 'no-store')
      ..set('X-Content-Type-Options', 'nosniff');

    Map<String, Object> error(String code, [int status = HttpStatus.ok]) {
      response.statusCode = status;
      return {'ok': false, 'code': code};
    }

    final route = request.uri.path.substring('/api/model/'.length);
    Map<String, Object> result;
    if (request.connectionInfo?.remoteAddress.isLoopback != true ||
        !_headerMatches(
          request,
          HttpHeaders.hostHeader,
          Uri.parse(origin).authority,
        ) ||
        !_headerMatches(request, 'origin', origin)) {
      result = error('invalid', HttpStatus.forbidden);
    } else if (request.method != 'POST') {
      result = error('invalid', HttpStatus.methodNotAllowed);
    } else if (request.headers.contentType?.mimeType != 'application/json') {
      result = error('invalid', HttpStatus.unsupportedMediaType);
    } else if (!_routes.contains(route) || request.uri.hasQuery) {
      result = error('invalid', HttpStatus.notFound);
    } else if (route != 'status' &&
        !_headerMatches(request, _sessionHeader, _session)) {
      result = error('invalid', HttpStatus.unauthorized);
    } else {
      try {
        final inputLimit = route == 'decide' ? null : _maxInput;
        if (inputLimit != null && request.contentLength > inputLimit) {
          throw const _ModelError('invalid');
        }
        final bytes = await _readBounded(
          request,
          inputLimit,
          'invalid',
        ).timeout(const Duration(seconds: 5));
        final payload = jsonDecode(utf8.decode(bytes));
        if (payload is! Map<String, dynamic>) {
          throw const _ModelError('invalid');
        }
        await (_restoring ??= _restore());
        if (route == 'decide') {
          if (payload.keys.any(
                (key) =>
                    key != 'messages' && key != 'purpose' && key != 'model',
              ) ||
              payload.containsKey('purpose') && payload['purpose'] != 'robot') {
            throw const _ModelError('invalid');
          }
          final configured = _config;
          final settings = _decisionSettings(payload);
          final messages = _decisionMessages(payload['messages']);
          if (payload['purpose'] == 'robot') {
            await _serveRobot(response, messages, settings, configured);
            return;
          }
          result = await _complete(
            messages,
            response.done,
            settings: settings,
            deadline: _decisionDeadline,
            decision: true,
          );
        } else {
          result = await _dispatch(route, payload, response.done);
        }
      } on _ModelError catch (failure) {
        result = error(
          failure.code,
          failure.code == 'invalid' ? HttpStatus.badRequest : HttpStatus.ok,
        );
      } on FormatException {
        result = error('invalid', HttpStatus.badRequest);
      } on TimeoutException {
        result = error('timeout', HttpStatus.requestTimeout);
      } catch (_) {
        result = error('network');
      }
    }

    try {
      response.write(jsonEncode(result));
      await response.close();
    } on IOException {
      // The caller may have closed the browser request while the model ran.
    }
  }

  Future<void> _serveRobot(
    HttpResponse response,
    List<Map<String, String>> messages,
    ModelConfig settings,
    ModelConfig configured,
  ) async {
    // HttpServer pauses its input while waiting for the response, so response.done
    // cannot notify us reliably when the browser abandons a silent request.
    // This one validated loopback request owns the socket until the reply.
    final socket = await response.detachSocket(writeHeaders: false);
    final disconnected = Completer<void>();
    void disconnect() {
      if (!disconnected.isCompleted) disconnected.complete();
    }

    final subscription = socket.listen(
      null,
      onDone: disconnect,
      onError: (Object _) => disconnect(),
    );
    unawaited(
      socket.done.then<void>(
        (_) => disconnect(),
        onError: (Object _) => disconnect(),
      ),
    );
    try {
      final result = !identical(_config, configured)
          ? <String, Object>{'ok': false, 'code': 'config'}
          : await Future.any<Map<String, Object>?>([
              _complete(
                messages,
                disconnected.future,
                settings: settings,
                robot: true,
                decision: true,
              ),
              disconnected.future.then((_) => null),
            ]);
      if (result == null || disconnected.isCompleted) return;
      final bytes = utf8.encode(jsonEncode(result));
      socket.add(
        ascii.encode(
          'HTTP/1.1 200 OK\r\n'
          'Content-Type: application/json; charset=utf-8\r\n'
          'Cache-Control: no-store\r\n'
          'X-Content-Type-Options: nosniff\r\n'
          'Connection: close\r\n'
          'Content-Length: ${bytes.length}\r\n\r\n',
        ),
      );
      socket.add(bytes);
      await socket.flush();
      await socket.close();
    } on IOException {
      // The caller can disconnect while the answer is being written.
    } on StateError {
      // The socket sink may already have been closed by that disconnect.
    } finally {
      await subscription.cancel();
      socket.destroy();
    }
  }

  Future<Map<String, Object>> _dispatch(
    String route,
    Map<String, dynamic> payload,
    Future<dynamic> responseDone,
  ) async {
    if (!{'config', 'models'}.contains(route) && payload.isNotEmpty) {
      throw const _ModelError('invalid');
    }
    switch (route) {
      case 'status':
        return {'ok': true, 'session': _session, 'config': _publicSettings()};
      case 'config':
        final next = _readConfig(payload);
        await _update(next);
        return {'ok': true, 'config': _publicSettings()};
      case 'clear':
        await _update(
          ModelConfig(
            baseUrl: _config.baseUrl,
            model: _config.model,
            reasoningEffort: _config.reasoningEffort,
          ),
        );
        return {'ok': true, 'config': _publicSettings()};
      case 'models':
        return _listModels(payload, responseDone);
      case 'test':
        return _testModel(responseDone);
      default:
        throw const _ModelError('invalid');
    }
  }

  static List<Map<String, String>> _decisionMessages(Object? messages) {
    if (messages is! List || messages.isEmpty) {
      throw const _ModelError('invalid');
    }
    final result = <Map<String, String>>[];
    String? previousRole;
    for (final message in messages) {
      if (message is! Map || message.length != 2) {
        throw const _ModelError('invalid');
      }
      final role = message['role'];
      final content = message['content'];
      if (role is! String ||
          !{'system', 'user', 'assistant'}.contains(role) ||
          (role == 'system' && previousRole != null) ||
          (role == 'assistant' && previousRole != 'user') ||
          content is! String ||
          content.trim().isEmpty) {
        throw const _ModelError('invalid');
      }
      result.add({'role': role, 'content': content});
      previousRole = role;
    }
    if (previousRole != 'user') throw const _ModelError('invalid');
    return result;
  }

  ModelConfig _readConfig(Map<String, dynamic> payload) {
    final url = payload['baseUrl'];
    final model = payload['model'];
    final remember = payload['remember'];
    final effort = payload.containsKey('reasoningEffort')
        ? payload['reasoningEffort']
        : 'high';
    if (payload.keys.any(
          (name) => !{
            'baseUrl',
            'model',
            'remember',
            'key',
            'reasoningEffort',
          }.contains(name),
        ) ||
        model is! String ||
        model.trim().isEmpty ||
        model.trim().length > 256 ||
        model.codeUnits.any((unit) => unit < 32 || unit == 127) ||
        remember is! bool ||
        effort is! String ||
        !{'low', 'medium', 'high'}.contains(effort)) {
      throw const _ModelError('config');
    }
    final baseUrl = _readBaseUrl(url);
    final nextKey = _resolveKey(payload, baseUrl);
    return ModelConfig(
      baseUrl: baseUrl,
      model: model.trim(),
      key: nextKey,
      remember: remember && nextKey.isNotEmpty,
      reasoningEffort: effort,
    );
  }

  static String _readBaseUrl(Object? raw) {
    if (raw is! String || raw.length > 1024) {
      throw const _ModelError('config');
    }
    final uri = Uri.tryParse(raw);
    if (uri == null ||
        uri.scheme != 'https' ||
        !uri.hasAuthority ||
        uri.host.isEmpty ||
        uri.authority.contains('@') ||
        uri.hasQuery ||
        uri.hasFragment ||
        raw.contains('\\') ||
        raw.codeUnits.any((unit) => unit < 33 || unit == 127)) {
      throw const _ModelError('config');
    }
    final host = uri.host.replaceFirst(RegExp(r'\.$'), '');
    final literal = InternetAddress.tryParse(host);
    if (literal != null
        ? !ModelNetwork.isPublic(literal)
        : !host.contains('.') ||
              RegExp(
                r'\.(local|localhost|internal|test|example|invalid|onion)$',
                caseSensitive: false,
              ).hasMatch(host)) {
      throw const _ModelError('config');
    }
    return raw.replaceFirst(RegExp(r'/+$'), '');
  }

  String _resolveKey(Map<String, dynamic> payload, String baseUrl) {
    if (!payload.containsKey('key')) {
      return _config.baseUrl.isNotEmpty &&
              _completionEndpoint(baseUrl) ==
                  _completionEndpoint(_config.baseUrl)
          ? _config.key
          : '';
    }
    final key = payload['key'];
    if (key is! String ||
        key.length > 4096 ||
        key.codeUnits.any((unit) => unit < 33 || unit > 126)) {
      throw const _ModelError('config');
    }
    return key;
  }

  static Uri _completionEndpoint(String baseUrl) {
    final base = Uri.parse(baseUrl).toString().replaceFirst(RegExp(r'/+$'), '');
    return Uri.parse(
      base.endsWith(_completionSuffix) ? base : '$base$_completionSuffix',
    );
  }

  static String _connectionBinding(ModelConfig settings) => jsonEncode([
    _completionEndpoint(settings.baseUrl).toString(),
    settings.key,
  ]);

  static bool _selectableModel(String model, String key) =>
      _modelId.hasMatch(model) && key.isNotEmpty && !model.contains(key);

  Map<String, Object> _publicSettings() => {
    ..._config.publicSettings,
    if (_testedModels.isNotEmpty) 'testedModels': List.of(_testedModels),
  };

  ModelConfig _decisionSettings(Map<String, dynamic> payload) {
    final settings = _config;
    if (!payload.containsKey('model')) return settings;
    final selected = payload['model'];
    if (selected is! String || !_testedModels.contains(selected)) {
      throw const _ModelError('tested_model_required');
    }
    return ModelConfig(
      baseUrl: settings.baseUrl,
      model: selected,
      key: settings.key,
      remember: settings.remember,
      reasoningEffort: settings.reasoningEffort,
    );
  }

  Future<void> _persistTested(ModelConfig settings) async {
    try {
      if (settings.remember && _testedModels.isNotEmpty) {
        await _vault.saveTested(
          _connectionBinding(settings),
          jsonEncode(_testedModels),
        );
      } else {
        await _vault.clearTested();
      }
    } catch (_) {
      // The verified list stays available for the current connector session.
    }
  }

  Future<Map<String, Object>> _testModel(Future<dynamic> responseDone) async {
    final probed = _config;
    final result = await _complete(
      [
        {'role': 'user', 'content': 'Reply with only OK.'},
      ],
      responseDone,
      settings: probed,
    );
    if (result['ok'] != true) return result;
    if (_saving || !identical(_config, probed)) {
      return {'ok': false, 'code': 'config'};
    }
    if (_selectableModel(probed.model, probed.key) &&
        (_testedModels.isEmpty || _testedModels.first != probed.model)) {
      _testedModels = [
        probed.model,
        ..._testedModels.where((name) => name != probed.model),
      ].take(_maxTestedModels).toList();
      if (probed.remember) await _persistTested(probed);
    }
    if (_saving || !identical(_config, probed)) {
      return {'ok': false, 'code': 'config'};
    }
    return {...result, 'config': _publicSettings()};
  }

  Future<void> _update(ModelConfig next) async {
    if (_saving) throw const _ModelError('config');
    _saving = true;
    final generation = _generation;
    final sameConnection =
        next.key.isNotEmpty &&
        _config.key.isNotEmpty &&
        _connectionBinding(next) == _connectionBinding(_config);
    try {
      if (next.remember) {
        await _vault.save(jsonEncode(next.storedSettings));
      } else {
        await _vault.clear();
      }
      if (generation != _generation) return;
      _config = next;
      if (!sameConnection) {
        _testedModels = const [];
        _outputCeilings.clear();
      }
      _closeRequests();
      if (next.remember) await _persistTested(next);
    } catch (_) {
      throw const _ModelError('config');
    } finally {
      _saving = false;
    }
  }

  Future<Map<String, Object>> _complete(
    List<Map<String, String>> messages,
    Future<dynamic> responseDone, {
    ModelConfig? settings,
    bool robot = false,
    bool decision = false,
    Duration deadline = _deadline,
  }) async {
    final requestSettings = settings ?? _config;
    return _withClient(
      requestSettings.key,
      responseDone,
      (client) => _request(
        client,
        requestSettings,
        messages,
        robot: robot,
        decision: decision,
      ),
      deadline: robot ? null : deadline,
    );
  }

  Future<Map<String, Object>> _listModels(
    Map<String, dynamic> payload,
    Future<dynamic> responseDone,
  ) async {
    if (payload.keys.any((name) => !{'baseUrl', 'key'}.contains(name))) {
      throw const _ModelError('invalid');
    }
    final baseUrl = payload.containsKey('baseUrl')
        ? _readBaseUrl(payload['baseUrl'])
        : _config.baseUrl;
    if (baseUrl.isEmpty) return {'ok': false, 'code': 'config'};
    final key = _resolveKey(payload, baseUrl);
    final completion = _completionEndpoint(baseUrl).toString();
    final prefix = completion.substring(
      0,
      completion.length - _completionSuffix.length,
    );
    return _withClient(key, responseDone, (client) async {
      final request = await client.getUrl(Uri.parse('$prefix/models'));
      request.followRedirects = false;
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $key');
      final response = await request.close();
      if (response.statusCode != HttpStatus.ok) return _upstreamError(response);

      final decoded = await _readUpstream(response);
      final data = decoded is Map ? decoded['data'] : null;
      if (data is! List) throw const _ModelError('invalid');
      final ids = <String>{};
      for (final entry in data) {
        final id = entry is Map ? entry['id'] : null;
        if (id is String &&
            _modelId.stringMatch(id) == id &&
            !id.contains(key)) {
          ids.add(id);
          if (ids.length == _maxModels) break;
        }
      }
      return {'ok': true, 'models': ids.toList()};
    });
  }

  Future<Map<String, Object>> _withClient(
    String key,
    Future<dynamic> responseDone,
    Future<Map<String, Object>> Function(HttpClient) send, {
    Duration? deadline = _deadline,
  }) async {
    if (key.isEmpty || _saving) return {'ok': false, 'code': 'config'};
    if (_clients.length >= 4) return {'ok': false, 'code': 'network'};
    final client = _clientFactory();
    _clients.add(client);
    // The connection factory hands HttpClient an already verified HTTPS
    // socket, including a system-selected CONNECT tunnel when needed.
    client
      ..connectionTimeout = deadline
      ..findProxy = null
      ..connectionFactory = ((uri, _, _) async =>
          _network.connect(uri, () => _clients.contains(client)));
    void cancel() {
      if (_clients.remove(client)) client.close(force: true);
    }

    unawaited(
      responseDone.then<void>((_) => cancel(), onError: (Object _) => cancel()),
    );
    try {
      final pending = send(client);
      return await (deadline == null ? pending : pending.timeout(deadline));
    } on TimeoutException {
      return {'ok': false, 'code': 'timeout'};
    } on FormatException {
      return {'ok': false, 'code': 'invalid'};
    } on ModelNetworkError catch (failure) {
      return {'ok': false, 'code': failure.code};
    } on _ModelError catch (failure) {
      return {'ok': false, 'code': failure.code};
    } catch (_) {
      return {'ok': false, 'code': 'network'};
    } finally {
      client.close(force: true);
      _clients.remove(client);
    }
  }

  Future<Map<String, Object>> _request(
    HttpClient client,
    ModelConfig settings,
    List<Map<String, String>> messages, {
    required bool robot,
    required bool decision,
  }) async {
    final endpoint = _completionEndpoint(settings.baseUrl);
    final official = endpoint.host == 'api.openai.com';
    final reasoningApplies = settings.reasoningApplies;
    final robotTokens =
        official &&
            endpoint.port == 443 &&
            _openAI128kOutputModels.hasMatch(settings.model)
        ? 128000
        : _robotOutputTokens;
    final cacheKey = (endpoint, settings.model);
    final initialTokens = official
        ? (robot ? robotTokens : (reasoningApplies ? 2048 : 512))
        : (robot ? _robotOutputTokens : 256);
    var tokens = official
        ? initialTokens
        : min(initialTokens, _outputCeilings[cacheKey] ?? initialTokens);
    var loweredTokens = false;
    var enlargedProbe = false;
    var omitTokens = false;
    var stream = false;
    var tokenField = official ? 'max_completion_tokens' : 'max_tokens';

    for (
      var attempt = 1;
      attempt <= 5 && _clients.contains(client);
      attempt++
    ) {
      final request = await client.postUrl(endpoint);
      request.followRedirects = false;
      request.headers
        ..contentType = ContentType.json
        ..set(HttpHeaders.authorizationHeader, 'Bearer ${settings.key}');
      request.write(
        jsonEncode({
          'model': settings.model,
          'messages': messages,
          'stream': stream,
          if (reasoningApplies) 'reasoning_effort': settings.reasoningEffort,
          if (!omitTokens) tokenField: tokens,
        }),
      );
      final response = await request.close();
      if (response.statusCode == HttpStatus.ok) {
        final limit = robot ? _maxRobotOutput : _maxOutput;
        final decoded = stream
            ? await _readStreamedCompletion(response, limit)
            : await _readUpstream(response, limit: limit);
        if (!official &&
            !decision &&
            !omitTokens &&
            !enlargedProbe &&
            !loweredTokens &&
            tokens == 256 &&
            attempt < 5 &&
            _emptyLengthCompletion(decoded)) {
          final larger = min(4096, _outputCeilings[cacheKey] ?? 4096);
          if (larger > tokens) {
            tokens = larger;
            enlargedProbe = true;
            continue;
          }
        }
        final result = _completionResult(decoded, settings.key);
        if (loweredTokens && !omitTokens && _clients.contains(client)) {
          if (!_outputCeilings.containsKey(cacheKey) &&
              _outputCeilings.length >= _maxModels) {
            _outputCeilings.remove(_outputCeilings.keys.first);
          }
          _outputCeilings[cacheKey] = min(
            _outputCeilings[cacheKey] ?? tokens,
            tokens,
          );
        }
        return result;
      }
      final error = await _completionError(response, decision: decision);
      final ceiling = error.ceiling;
      if (attempt == 5 || official) return {'ok': false, 'code': error.code};
      if (!omitTokens &&
          !loweredTokens &&
          ceiling != null &&
          ceiling < tokens) {
        tokens = ceiling;
        loweredTokens = true;
      } else if (!stream && error.code == 'model_stream_required') {
        stream = true;
      } else if (!omitTokens &&
          tokenField == 'max_tokens' &&
          error.useCompletionTokens) {
        tokenField = 'max_completion_tokens';
      } else if (!omitTokens && error.omitTokens) {
        omitTokens = true;
      } else {
        return {'ok': false, 'code': error.code};
      }
    }
    return {'ok': false, 'code': 'network'};
  }

  static bool _emptyLengthCompletion(dynamic decoded) {
    final choices = decoded is Map ? decoded['choices'] : null;
    final first = choices is List && choices.isNotEmpty ? choices.first : null;
    if (first is! Map || first['finish_reason'] != 'length') return false;
    final message = first['message'];
    final content = message is Map ? message['content'] : null;
    return content == null || content is String && content.trim().isEmpty;
  }

  static Map<String, Object> _completionResult(dynamic decoded, String key) {
    final choices = decoded is Map ? decoded['choices'] : null;
    final first = choices is List && choices.isNotEmpty ? choices.first : null;
    final message = first is Map ? first['message'] : null;
    final content = message is Map ? message['content'] : null;
    if (content is! String || content.trim().isEmpty) {
      throw const _ModelError('invalid');
    }
    if (content.contains(key) || content.contains('Bearer ')) {
      throw const _ModelError('invalid');
    }
    final result = <String, Object>{'ok': true, 'content': content};
    final usage = decoded['usage'];
    if (usage is Map) {
      final promptDetails = usage['prompt_tokens_details'];
      final completionDetails = usage['completion_tokens_details'];
      final values = <String, int?>{
        'inputTokens': _reportedCount(usage['prompt_tokens']),
        'outputTokens': _reportedCount(usage['completion_tokens']),
        'cachedTokens':
            _reportedCount(
              promptDetails is Map ? promptDetails['cached_tokens'] : null,
            ) ??
            _reportedCount(usage['prompt_cache_hit_tokens']),
        'cacheWriteTokens':
            _reportedCount(
              promptDetails is Map ? promptDetails['cache_write_tokens'] : null,
            ) ??
            _reportedCount(usage['prompt_cache_write_tokens']),
        'reasoningTokens': _reportedCount(
          completionDetails is Map
              ? completionDetails['reasoning_tokens']
              : null,
        ),
      }..removeWhere((_, value) => value == null);
      if (values.isNotEmpty) result['usage'] = values;
    }
    return result;
  }

  static int? _reportedCount(Object? value) {
    if (value is! num ||
        !value.isFinite ||
        value < 0 ||
        value > 9007199254740991) {
      return null;
    }
    final count = value.toInt();
    return count == value ? count : null;
  }

  static Future<
    ({String code, int? ceiling, bool useCompletionTokens, bool omitTokens})
  >
  _completionError(
    HttpClientResponse response, {
    required bool decision,
  }) async {
    final status = response.statusCode;
    ({String code, int? ceiling, bool useCompletionTokens, bool omitTokens})
    error(
      String code, {
      int? ceiling,
      bool useCompletionTokens = false,
      bool omitTokens = false,
    }) => (
      code: code,
      ceiling: ceiling,
      useCompletionTokens: useCompletionTokens,
      omitTokens: omitTokens,
    );
    if (status == 404) return error('model_unavailable');
    if (!_contextErrorStatuses.contains(status) && status != 403) {
      return error(_statusCode(status));
    }
    Object? data;
    try {
      data = await _readUpstream(response, limit: _maxProviderError);
    } on FormatException {
      // Unstructured bodies never drive retries.
    } on _ModelError {
      // Oversized bodies never drive retries.
    }
    final detail = data is Map ? data['error'] : null;
    if (detail is Map) {
      final codes = [detail['code'], detail['type']]
          .where((value) => value is String || value is int)
          .map((value) => value.toString().trim().toLowerCase());
      if (decision && codes.any(_contextErrorCodes.contains)) {
        return error('context_length_exceeded');
      }
      if (codes.any(_unavailableCodes.contains)) {
        return error('model_unavailable');
      }
      if (status == 400 || status == 422) {
        final message = detail['message'] is String
            ? (detail['message'] as String).toLowerCase()
            : '';
        if (codes.any(_streamErrorCodes.contains) ||
            _requiresStream.hasMatch(message)) {
          return error('model_stream_required');
        }
        if (_requiresCompletionTokens.hasMatch(message)) {
          return error('model_parameter', useCompletionTokens: true);
        }
        final param = detail['param'];
        final namedOutput =
            param == 'max_tokens' || param == 'max_completion_tokens';
        final codedOutput = codes.any(_outputErrorCodes.contains);
        final token = param == null
            ? _outputTokenName.firstMatch(message)
            : null;
        if (namedOutput || codedOutput || token != null) {
          final scopedMessage = namedOutput || codedOutput
              ? message
              : message.substring(token!.start);
          final ceiling = _outputCeiling(
            scopedMessage,
            namedOutput || codedOutput ? detail : const {},
          );
          final unsupportedField =
              namedOutput ||
              token != null &&
                  (codes.contains('1214') ||
                      _unsupportedOutputField.hasMatch(message));
          if (ceiling != null ||
              codedOutput ||
              unsupportedField ||
              _mentionsOutputRange.hasMatch(scopedMessage)) {
            return error(
              'model_output_limit',
              ceiling: ceiling,
              omitTokens: ceiling == null && unsupportedField,
            );
          }
        }
      }
    }
    return error(
      status == 400 || status == 422 ? 'model_parameter' : _statusCode(status),
    );
  }

  static final _outputTokenName = RegExp(r'\bmax_(?:completion_)?tokens\b');
  static final _unsupportedOutputField = RegExp(
    r'\b(?:unsupported|not supported|unrecognized|unknown parameter|unexpected parameter)\b',
  );
  static final _mentionsOutputRange = RegExp(
    r'\b(?:range|between|maximum|upper limit|out of bounds|at most|less than or equal)\b',
  );
  static final _outputBounds = [
    RegExp(r'\[\s*\d+\s*,\s*(\d+)\s*\]'),
    RegExp(r'\bbetween\s+\d+\s+and\s+(\d+)\b'),
    RegExp(r'\b(?:range|from)\s*(?:of\s+)?\d+\s*(?:to|-)\s*(\d+)\b'),
    RegExp(
      r'(?:\b(?:at most|no more than|less than or equal to|cannot exceed|must not exceed|upper limit|maximum(?: allowed)?(?: (?:value|limit))?)\b\s*(?:is|of|:|=)?\s*|<=\s*)(\d{1,3}(?:,\d{3})+|\d+)(?![\d.]|,\d)',
    ),
  ];
  static final _requiresCompletionTokens = RegExp(
    r'\buse\s+[`\x22\x27]?max_completion_tokens[`\x22\x27]?\s+instead\b',
  );
  static final _requiresStream = RegExp(
    r'\b(?:only supports? (?:streaming|sse)|streaming(?: mode)? is required|'
    r'requires? (?:streaming|sse)|stream[`\x22\x27]?\s+must be\s+(?:set to\s+)?true|'
    r'(?:requires?|must use|only supports?)\s+[`\x22\x27]?stream[`\x22\x27]?\s*[:=]\s*true|'
    r'non[- ]streaming (?:is )?not supported)\b',
  );

  static int? _outputCeiling(String message, Map detail) {
    int? valid(Object? value) =>
        value is int && value > 0 && value < _robotOutputTokens ? value : null;
    for (final ceiling in [
      detail['maximum'],
      detail['max'],
      detail['max_allowed'],
    ]) {
      final count = valid(ceiling);
      if (count != null) return count;
    }
    for (final pattern in _outputBounds) {
      final count = valid(
        int.tryParse(
          pattern.firstMatch(message)?.group(1)?.replaceAll(',', '') ?? '',
        ),
      );
      if (count != null) return count;
    }
    return null;
  }

  static Future<dynamic> _readStreamedCompletion(
    HttpClientResponse response,
    int limit,
  ) async {
    if (response.contentLength > limit) throw const _ModelError('invalid');
    final content = StringBuffer();
    final dataLines = <String>[];
    final jsonBody = StringBuffer();
    bool? jsonResponse;
    Object? usage;
    var terminal = false;
    String? finishReason;

    Stream<List<int>> boundedChunks() async* {
      var bytes = 0;
      await for (final chunk in response) {
        bytes += chunk.length;
        if (bytes > limit) throw const _ModelError('invalid');
        yield chunk;
      }
    }

    bool readEvent() {
      final data = dataLines.join('\n');
      dataLines.clear();
      if (data.trim() == '[DONE]') {
        terminal = true;
        return true;
      }
      final frame = jsonDecode(data);
      if (frame is! Map || frame['error'] != null) {
        throw const _ModelError('invalid');
      }
      if (frame['usage'] is Map) usage = frame['usage'];
      final choices = frame['choices'];
      if (choices is List && choices.isNotEmpty) {
        final first = choices.first;
        if (first is! Map) throw const _ModelError('invalid');
        final delta = first['delta'];
        if (delta is Map && delta['content'] is String) {
          content.write(delta['content']);
        }
        final reason = first['finish_reason'];
        if (reason is String) {
          terminal = true;
          finishReason = reason;
        }
      }
      return false;
    }

    final lines = utf8.decoder
        .bind(boundedChunks())
        .transform(const LineSplitter());
    await for (final line in lines) {
      if (jsonResponse == null && line.trim().isNotEmpty) {
        jsonResponse = line.trimLeft().startsWith('{');
      }
      if (jsonResponse == true) {
        jsonBody.writeln(line);
        continue;
      }
      if (line.startsWith('data:')) {
        dataLines.add(line.substring(5).trimLeft());
      } else if (line.isEmpty && dataLines.isNotEmpty && readEvent()) {
        break;
      }
    }
    if (jsonResponse == true) return jsonDecode(jsonBody.toString());
    if (dataLines.isNotEmpty) readEvent();
    if (!terminal) throw const _ModelError('invalid');
    return {
      'choices': [
        {
          'message': {'content': content.toString()},
          'finish_reason': ?finishReason,
        },
      ],
      'usage': usage,
    };
  }

  static Map<String, Object> _upstreamError(HttpClientResponse response) => {
    'ok': false,
    'code': _statusCode(response.statusCode),
  };

  static String _statusCode(int statusCode) => switch (statusCode) {
    401 || 403 => 'auth',
    402 || 429 => 'quota',
    408 || 504 => 'timeout',
    >= 300 && < 400 || 400 || 404 || 422 => 'config',
    _ => 'network',
  };

  static Future<dynamic> _readUpstream(
    HttpClientResponse response, {
    int limit = _maxOutput,
  }) async {
    if (response.contentLength > limit) throw const _ModelError('invalid');
    return jsonDecode(
      utf8.decode(await _readBounded(response, limit, 'invalid')),
    );
  }

  static bool _headerMatches(
    HttpRequest request,
    String name,
    String expected,
  ) {
    final values = request.headers[name];
    return values?.length == 1 && values!.single == expected;
  }

  static Future<List<int>> _readBounded(
    Stream<List<int>> source,
    int? limit,
    String code,
  ) async {
    final bytes = BytesBuilder(copy: false);
    await for (final chunk in source) {
      if (limit != null && bytes.length + chunk.length > limit) {
        throw _ModelError(code);
      }
      bytes.add(chunk);
    }
    return bytes.takeBytes();
  }
}
