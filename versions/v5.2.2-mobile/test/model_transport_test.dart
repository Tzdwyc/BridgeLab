import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:bridgelab_v03_mobile/model_connector.dart';
import 'package:flutter_test/flutter_test.dart';

import 'model_connector_test.dart' show MemoryVault;

class StubClient implements HttpClient {
  StubClient(this.response, [this.retries = const []]);

  final StubResponse response;
  final List<StubResponse> retries;
  final requests = <StubRequest>[];
  late Uri url;
  late String method;
  late StubRequest request;
  final closed = Completer<void>();

  @override
  Duration? connectionTimeout;

  @override
  set findProxy(String Function(Uri)? value) {}

  @override
  set connectionFactory(
    Future<ConnectionTask<Socket>> Function(Uri, String?, int?)? value,
  ) {}

  @override
  Future<HttpClientRequest> postUrl(Uri value) => _open('POST', value);

  @override
  Future<HttpClientRequest> getUrl(Uri value) => _open('GET', value);

  Future<HttpClientRequest> _open(String verb, Uri value) async {
    method = verb;
    url = value;
    request = StubRequest(
      requests.isEmpty ? response : retries[requests.length - 1],
    );
    requests.add(request);
    return request;
  }

  @override
  void close({bool force = false}) {
    if (!closed.isCompleted) closed.complete();
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class StubRequest implements HttpClientRequest {
  StubRequest(this.response);

  final StubResponse response;
  @override
  HttpHeaders headers = StubHeaders();
  @override
  bool followRedirects = true;
  String? body;

  @override
  void write(Object? value) => body = value as String;
  @override
  Future<HttpClientResponse> close() async {
    await response.beforeHeaders();
    return response;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class StubHeaders implements HttpHeaders {
  @override
  ContentType? contentType;
  final values = <String, Object>{};
  @override
  void set(String name, Object value, {bool preserveHeaderCase = false}) {
    values[name] = value;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class StubResponse extends Stream<List<int>> implements HttpClientResponse {
  StubResponse(this.statusCode, this.payload);
  @override
  final int statusCode;
  final Map<String, Object> payload;
  Future<void> beforeHeaders() async {}
  List<int> get bytes => utf8.encode(jsonEncode(payload));
  @override
  int get contentLength => bytes.length;
  @override
  StreamSubscription<List<int>> listen(
    void Function(List<int>)? onData, {
    Function? onError,
    void Function()? onDone,
    bool? cancelOnError,
  }) => Stream.value(bytes).listen(
    onData,
    onError: onError,
    onDone: onDone,
    cancelOnError: cancelOnError,
  );
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class PendingResponse extends StubResponse {
  PendingResponse() : super(200, const {});

  final started = Completer<void>();
  final reply = Completer<void>();

  @override
  Future<void> beforeHeaders() {
    started.complete();
    return reply.future;
  }
}

class EventStreamResponse extends StubResponse {
  EventStreamResponse(this.events) : super(200, const {});

  final String events;

  @override
  List<int> get bytes => utf8.encode(events);

  final cancelled = Completer<void>();

  @override
  StreamSubscription<List<int>> listen(
    void Function(List<int>)? onData, {
    Function? onError,
    void Function()? onDone,
    bool? cancelOnError,
  }) {
    final controller = StreamController<List<int>>(
      onCancel: () => cancelled.complete(),
    )..add(bytes);
    return controller.stream.listen(
      onData,
      onError: onError,
      onDone: onDone,
      cancelOnError: cancelOnError,
    );
  }
}

class ConnectorFixture {
  ConnectorFixture(
    this.replies, {
    MemoryVault? vault,
    this.retryReplies = const {},
  }) : vault = vault ?? MemoryVault();

  final List<StubResponse> replies;
  final Map<int, List<StubResponse>> retryReplies;
  final clients = <StubClient>[];
  final MemoryVault vault;
  final caller = HttpClient();
  late final model = ModelConnector(
    vault: vault,
    clientFactory: () {
      final index = clients.length;
      final client = StubClient(
        replies[index],
        retryReplies[index] ?? const [],
      );
      clients.add(client);
      return client;
    },
  );
  late final String origin;
  String? session;

  Future<void> start() async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    origin = 'http://127.0.0.1:${server.port}';
    server.listen((request) => model.serve(request, origin));
    addTearDown(() async {
      caller.close(force: true);
      model.close();
      await server.close(force: true);
    });
    session = (await post('status'))['session'] as String;
  }

  Future<Map> post(String route, [Map payload = const {}]) async {
    final request = await preparePost(route, payload);
    final response = await request.close();
    return jsonDecode(await utf8.decoder.bind(response).join()) as Map;
  }

  Future<HttpClientRequest> preparePost(String route, Map payload) async {
    final request = await caller.postUrl(Uri.parse('$origin/api/model/$route'));
    request.headers
      ..contentType = ContentType.json
      ..set('origin', origin);
    final token = session;
    if (token != null) {
      request.headers.set('X-BridgeLab-Model-Session', token);
    }
    final bytes = utf8.encode(jsonEncode(payload));
    request.contentLength = bytes.length;
    request.add(bytes);
    return request;
  }
}

void main() {
  test(
    'only successful models on the current credential can be selected',
    () async {
      final ok = StubResponse(200, {
        'choices': [
          {
            'message': {'content': 'OK'},
          },
        ],
      });
      final fixture = ConnectorFixture([ok, StubResponse(401, {}), ok, ok]);
      await fixture.start();
      const base = 'https://example.com/v1';
      const key = 'fixture-credential-for-model-selection';
      const messages = [
        {'role': 'user', 'content': 'Choose a bridge action.'},
      ];
      await fixture.post('config', {
        'baseUrl': base,
        'model': 'confirmed-a',
        'key': key,
        'remember': true,
      });
      expect((await fixture.post('status'))['config']['testedModels'], isNull);
      expect((await fixture.post('test'))['config']['testedModels'], [
        'confirmed-a',
      ]);
      await fixture.post('config', {
        'baseUrl': '$base/chat/completions',
        'model': 'confirmed-b',
        'remember': true,
      });
      expect((await fixture.post('test'))['ok'], false);
      expect((await fixture.post('status'))['config']['testedModels'], [
        'confirmed-a',
      ]);
      final rejected = await fixture.post('decide', {
        'messages': messages,
        'model': 'confirmed-b',
      });
      expect(rejected['ok'], false);
      expect(rejected['code'], 'tested_model_required');
      expect(fixture.clients, hasLength(2));
      expect((await fixture.post('test'))['config']['testedModels'], [
        'confirmed-b',
        'confirmed-a',
      ]);
      expect(
        (await fixture.post('decide', {
          'messages': messages,
          'purpose': 'robot',
          'model': 'confirmed-a',
        }))['ok'],
        true,
      );
      expect(
        jsonDecode(fixture.clients.last.request.body!)['model'],
        'confirmed-a',
      );
      expect((await fixture.post('status'))['config']['model'], 'confirmed-b');
      final restored = ConnectorFixture([], vault: fixture.vault);
      await restored.start();
      expect((await restored.post('status'))['config']['testedModels'], [
        'confirmed-b',
        'confirmed-a',
      ]);
      expect(jsonEncode(await restored.post('status')), isNot(contains(key)));
      await restored.post('config', {
        'baseUrl': base,
        'model': 'confirmed-a',
        'key': 'new-fixture-credential',
        'remember': true,
      });
      expect((await restored.post('status'))['config']['testedModels'], isNull);
      expect(
        (await restored.post('decide', {
          'messages': messages,
          'model': 'confirmed-a',
        }))['ok'],
        false,
      );
      expect(restored.clients, isEmpty);
    },
  );

  test(
    'sends 200000 robot tokens without a deadline and preserves nonrobot deadlines',
    () async {
      final deadlines = <Duration>[];
      await runZoned(
        () async {
          final completion = StubResponse(200, {
            'choices': [
              {
                'message': {'content': 'OK'},
              },
            ],
          });
          final cases = [
            (
              'https://api.openai.com/v1',
              'gpt-6.2-sol',
              'high',
              true,
              'max_completion_tokens',
              128000,
            ),
            (
              'https://api.openai.com/v1',
              'gpt-5',
              'high',
              false,
              'max_completion_tokens',
              2048,
            ),
            (
              'https://api.openai.com/v1',
              'GPT-6.2-ASTRA-2026-12-01',
              'low',
              true,
              'max_completion_tokens',
              128000,
            ),
            (
              'https://api.openai.com/v1',
              'bridge',
              'high',
              true,
              'max_completion_tokens',
              200000,
            ),
            (
              'https://example.com/v1',
              'gpt-6.2-sol',
              'high',
              true,
              'max_tokens',
              200000,
            ),
            (
              'https://example.com/v1',
              'bridge',
              'high',
              false,
              'max_tokens',
              256,
            ),
          ];
          final fixture = ConnectorFixture([
            ...List.filled(cases.length + 1, completion),
            StubResponse(200, {'data': []}),
          ]);
          fixture.caller.idleTimeout = const Duration(seconds: 7);
          await fixture.start();
          final messages = [
            {'role': 'user', 'content': 'choose a bridge action'},
          ];
          for (final (baseUrl, model, effort, robot, field, tokenLimit)
              in cases) {
            expect(
              (await fixture.post('config', {
                'baseUrl': baseUrl,
                'model': model,
                'key': 'dummy-for-deadline-test',
                'remember': false,
                'reasoningEffort': effort,
              }))['ok'],
              true,
            );
            deadlines.clear();
            expect(
              (await fixture.post('decide', {
                'messages': messages,
                if (robot) 'purpose': 'robot',
              }))['ok'],
              true,
            );
            final expected = robot ? null : const Duration(seconds: 30);
            expect(deadlines, robot ? isEmpty : [expected]);
            expect(fixture.clients.last.connectionTimeout, expected);
            final body = jsonDecode(fixture.clients.last.request.body!) as Map;
            expect(body, isNot(contains('purpose')));
            expect(body[field], tokenLimit);
            expect(
              body,
              isNot(
                contains(
                  field == 'max_tokens'
                      ? 'max_completion_tokens'
                      : 'max_tokens',
                ),
              ),
            );
          }

          deadlines.clear();
          expect(
            (await fixture.post('decide', {
              'messages': messages,
              'purpose': 'hint',
            }))['code'],
            'invalid',
          );
          expect(
            (await fixture.post('decide', {
              'messages': messages,
              'purpose': 'robot',
              'timeoutMs': 120000,
            }))['code'],
            'invalid',
          );
          expect(deadlines, isEmpty);

          expect((await fixture.post('test'))['ok'], true);
          expect((await fixture.post('models'))['ok'], true);
          expect(deadlines, List.filled(2, const Duration(seconds: 15)));
          expect(
            fixture.clients
                .skip(cases.length)
                .map((client) => client.connectionTimeout),
            List.filled(2, const Duration(seconds: 15)),
          );
        },
        zoneSpecification: ZoneSpecification(
          createTimer: (self, parent, zone, duration, callback) {
            if ([15, 30, 60].contains(duration.inSeconds)) {
              deadlines.add(duration);
            }
            return parent.createTimer(zone, duration, callback);
          },
        ),
      );
    },
  );

  test('cancels a silent robot upstream when the caller disconnects', () async {
    final upstream = PendingResponse();
    final fixture = ConnectorFixture([upstream]);
    await fixture.start();
    await fixture.post('config', {
      'baseUrl': 'https://example.com/v1',
      'model': 'bridge',
      'key': 'dummy-for-abort-test',
      'remember': false,
    });
    addTearDown(() => upstream.reply.complete());
    final caller = await fixture.preparePost('decide', {
      'messages': [
        {'role': 'user', 'content': 'choose'},
      ],
      'purpose': 'robot',
    });
    final disconnected = expectLater(
      caller.close(),
      throwsA(isA<IOException>()),
    );
    await upstream.started.future;
    caller.abort(const HttpException('test caller aborted'));
    await disconnected;
    await fixture.clients.single.closed.future.timeout(
      const Duration(seconds: 2),
    );
  });

  test('accepts robot JSON above the usual response byte limit', () async {
    final content = '选择' * 25000;
    final reply = StubResponse(200, {
      'choices': [
        {
          'message': {'content': content},
        },
      ],
    });
    final fixture = ConnectorFixture([reply, reply]);
    await fixture.start();
    await fixture.post('config', {
      'baseUrl': 'https://example.com/v1',
      'model': 'bridge',
      'key': 'dummy-for-envelope-test',
      'remember': false,
    });
    final messages = [
      {'role': 'user', 'content': 'choose'},
    ];
    expect(await fixture.post('decide', {'messages': messages}), {
      'ok': false,
      'code': 'invalid',
    });
    expect(
      await fixture.post('decide', {'messages': messages, 'purpose': 'robot'}),
      {'ok': true, 'content': content},
    );
  });

  test(
    'uses one fixed-target Chat Completions request and normalizes reported cache usage',
    () async {
      final fixture = ConnectorFixture([
        StubResponse(200, {
          'choices': [
            {
              'message': {'content': '{"choice":1}'},
            },
          ],
          'usage': {
            'prompt_tokens': 1024,
            'completion_tokens': 20,
            'prompt_tokens_details': {'cached_tokens': 512},
          },
        }),
        StubResponse(200, {
          'choices': [
            {
              'message': {'content': 'OK'},
            },
          ],
          'usage': {'prompt_tokens': 10, 'prompt_cache_hit_tokens': 0},
        }),
        StubResponse(307, {}),
        StubResponse(429, {}),
      ]);
      await fixture.start();
      final clients = fixture.clients;
      final post = fixture.post;
      const dummyKey = 'dummy-for-transport-test';
      Future<void> configure(String url) async {
        expect(
          (await post('config', {
            'baseUrl': url,
            'model': 'bridge',
            'key': dummyKey,
            'remember': false,
          }))['ok'],
          true,
        );
      }

      await configure('https://api.openai.com/v1');
      final messages = [
        {'role': 'system', 'content': 'stable bridge prefix'},
        {'role': 'user', 'content': 'current view'},
      ];
      final decision = await post('decide', {'messages': messages});
      expect(
        clients.single.url.toString(),
        'https://api.openai.com/v1/chat/completions',
      );
      expect(clients.single.request.followRedirects, false);
      expect(
        (clients.single.request.headers as StubHeaders).values['authorization'],
        'Bearer $dummyKey',
      );
      expect(jsonDecode(clients.single.request.body!), {
        'model': 'bridge',
        'messages': messages,
        'stream': false,
        'max_completion_tokens': 512,
      });
      expect(decision, {
        'ok': true,
        'content': '{"choice":1}',
        'usage': {'inputTokens': 1024, 'outputTokens': 20, 'cachedTokens': 512},
      });

      await configure('https://api.example.com/custom/chat/completions');
      final probe = await post('test');
      expect(
        clients[1].url.toString(),
        'https://api.example.com/custom/chat/completions',
      );
      final probeBody = jsonDecode(clients[1].request.body!) as Map;
      expect(probeBody['max_tokens'], 256);
      expect(probeBody['messages'], isNot(messages));
      expect(clients[1].request.body, isNot(contains('stable bridge prefix')));
      expect(probe['usage'], {'inputTokens': 10, 'cachedTokens': 0});
      expect((await post('test'))['ok'], false);
      expect(clients[2].request.followRedirects, false);
      expect(await post('test'), {'ok': false, 'code': 'quota'});
      expect(clients, hasLength(4));
    },
  );

  test('forwards full ordered board histories', () async {
    const choices = [
      {
        'message': {'content': '{"choice":1}'},
      },
    ];
    final fixture = ConnectorFixture([
      StubResponse(200, {
        'choices': choices,
        'usage': {
          'prompt_tokens': 1024,
          'completion_tokens': 40,
          'prompt_tokens_details': {
            'cached_tokens': 'invalid',
            'cache_write_tokens': 0,
          },
          'prompt_cache_hit_tokens': 256,
          'prompt_cache_write_tokens': 9,
          'completion_tokens_details': {'reasoning_tokens': 4},
          'ignored': 'extra metadata',
        },
      }),
      StubResponse(200, {
        'choices': choices,
        'usage': {
          'prompt_cache_miss_tokens': 1024,
          'prompt_cache_write_tokens': 1.5,
          'completion_tokens': -8,
        },
      }),
      StubResponse(200, {
        'choices': choices,
        'usage': {
          'prompt_tokens_details': {'cached_tokens': 0},
          'prompt_cache_hit_tokens': 256,
          'prompt_cache_write_tokens': 7,
        },
      }),
    ]);
    await fixture.start();
    final post = fixture.post;
    final configured = await post('config', {
      'baseUrl': 'https://api.openai.com/v1',
      'model': 'bridge',
      'key': 'dummy-for-transport-test',
      'remember': false,
    });
    expect(configured['ok'], true);
    const system = {'role': 'system', 'content': 'stable bridge prefix'};
    const user = {'role': 'user', 'content': 'choose'};
    const assistant = {'role': 'assistant', 'content': ' {"choice":1} '};
    final messages = [
      system,
      user,
      assistant,
      user,
      {'role': 'user', 'content': 'correction'},
    ];
    expect((await post('decide', {'messages': messages}))['usage'], {
      'inputTokens': 1024,
      'outputTokens': 40,
      'cachedTokens': 256,
      'cacheWriteTokens': 0,
      'reasoningTokens': 4,
    });
    final firstBody = jsonDecode(fixture.clients.single.request.body!) as Map;
    expect(firstBody['messages'], messages);
    final longHistory = [
      {'role': 'system', 'content': '牌' * 350000},
      for (var i = 0; i < 400; i++) ...[user, assistant],
      user,
    ];
    for (final invalid in [
      [user, system, user],
      [system, assistant, user],
      [user, assistant],
      [
        user,
        {...assistant, 'reasoning_content': 'extra field'},
        user,
      ],
      [
        user,
        {'role': 'tool', 'content': 'invalid role'},
        user,
      ],
      [
        user,
        {'role': 'user', 'content': '   '},
      ],
    ]) {
      expect(await post('decide', {'messages': invalid}), {
        'ok': false,
        'code': 'invalid',
      });
    }
    expect(await post('status', {'excess': 'x' * 70000}), {
      'ok': false,
      'code': 'invalid',
    });
    expect(fixture.clients, hasLength(1));
    expect(
      await post('decide', {'messages': longHistory, 'purpose': 'robot'}),
      {'ok': true, 'content': '{"choice":1}'},
    );
    final longBody = jsonDecode(fixture.clients.last.request.body!) as Map;
    expect(longBody['messages'], longHistory);
    expect((await post('decide', {'messages': messages}))['usage'], {
      'cachedTokens': 0,
      'cacheWriteTokens': 7,
    });
  });

  test(
    'returns only validated upstream context diagnostics for decisions',
    () async {
      const key = 'credential-that-must-not-escape';
      final coded = {
        'error': {'code': 'context_length_exceeded', 'message': key},
      };
      final fixture = ConnectorFixture([
        StubResponse(400, coded),
        StubResponse(400, {
          'error': {'message': 'maximum context length exceeded $key'},
        }),
        StubResponse(413, {}),
        StubResponse(429, coded),
        StubResponse(400, coded),
      ]);
      await fixture.start();
      await fixture.post('config', {
        'baseUrl': 'https://example.com/v1',
        'model': 'bridge',
        'key': key,
        'remember': false,
      });
      final decision = {
        'messages': [
          {'role': 'user', 'content': 'choose'},
        ],
        'purpose': 'robot',
      };
      for (final code in [
        'context_length_exceeded',
        'model_parameter',
        'network',
        'quota',
      ]) {
        expect(await fixture.post('decide', decision), {
          'ok': false,
          'code': code,
        });
      }
      expect(await fixture.post('test'), {
        'ok': false,
        'code': 'model_parameter',
      });
    },
  );

  test(
    'retries a declared ceiling and remembers it only after success',
    () async {
      final range = StubResponse(400, {
        'error': {'message': 'The valid range of max_tokens is [1, 32768]'},
      });
      final groupedCeiling = StubResponse(400, {
        'error': {'message': 'max_tokens maximum is 32,768'},
      });
      final anotherRange = StubResponse(422, {
        'error': {'param': 'max_tokens', 'message': 'must be at most 2048'},
      });
      final ok = StubResponse(200, {
        'choices': [
          {
            'message': {'content': 'OK'},
          },
        ],
      });
      final fixture = ConnectorFixture(
        [ok, range, groupedCeiling, ok, ok],
        retryReplies: {
          1: [anotherRange],
          2: [ok],
        },
      );
      await fixture.start();
      const model = 'bridge-robot';
      const settings = {
        'baseUrl': 'https://example.com/v1',
        'model': model,
        'key': 'test-model-secret',
        'remember': false,
      };
      const action = {
        'purpose': 'robot',
        'model': model,
        'messages': [
          {'role': 'user', 'content': 'Choose a call.'},
        ],
      };
      List<dynamic> limits(int index) => fixture.clients[index].requests
          .map((request) => jsonDecode(request.body!)['max_tokens'])
          .toList();
      await fixture.post('config', settings);
      expect((await fixture.post('test'))['ok'], true);
      expect(await fixture.post('decide', action), {
        'ok': false,
        'code': 'model_output_limit',
      });
      expect((await fixture.post('decide', action))['ok'], true);
      expect((await fixture.post('decide', action))['ok'], true);
      await fixture.post('config', {
        ...settings,
        'key': 'second-test-model-secret',
      });
      final defaultAction = {...action}..remove('model');
      expect((await fixture.post('decide', defaultAction))['ok'], true);
      expect(
        [for (var i = 0; i < 5; i++) limits(i)],
        [
          [256],
          [200000, 32768],
          [200000, 32768],
          [32768],
          [200000],
        ],
      );
    },
  );

  test(
    'uses explicit token-field and streaming requirements without exposing reasoning',
    () async {
      final fixture = ConnectorFixture(
        [
          StubResponse(400, {
            'error': {
              'message':
                  'max_tokens is unsupported; use max_completion_tokens instead.',
            },
          }),
        ],
        retryReplies: {
          0: [
            StubResponse(400, {
              'error': {'message': 'This model only supports stream=true.'},
            }),
            EventStreamResponse(
              'data: {"choices":[{"delta":{"reasoning_content":"private-thought","content":"O"}}]}\n\n'
              'data: {"choices":[{"delta":{"content":"K"},"finish_reason":"stop"}]}\n\n'
              'data: {"choices":[],"usage":{"completion_tokens":2}}\n\n'
              'data: [DONE]\n\n',
            ),
          ],
        },
      );
      await fixture.start();
      await fixture.post('config', {
        'baseUrl': 'https://example.com/v1',
        'model': 'bridge-robot',
        'key': 'test-model-secret',
        'remember': false,
      });
      final result = await fixture.post('test');
      expect(result['ok'], true);
      expect(result['content'], 'OK');
      expect(result['usage'], {'outputTokens': 2});
      expect(jsonEncode(result), isNot(contains('private-thought')));
      final requests = fixture.clients.single.requests
          .map((request) => jsonDecode(request.body!))
          .toList();
      expect(requests.map((request) => request['stream']), [
        false,
        false,
        true,
      ]);
      expect(requests.map((request) => request['max_tokens']), [
        256,
        null,
        null,
      ]);
      expect(requests.map((request) => request['max_completion_tokens']), [
        null,
        256,
        256,
      ]);
    },
  );

  test(
    'maps typed model and context errors with no speculative retries',
    () async {
      final fixture = ConnectorFixture([
        StubResponse(422, {
          'error': {'code': 1261, 'message': 'max_tokens range [1, 8192]'},
        }),
        StubResponse(400, {
          'error': {'code': 1211},
        }),
        StubResponse(422, {
          'error': {'code': 'ModelNotFound'},
        }),
        StubResponse(422, {
          'error': {
            'param': 'temperature',
            'message':
                'temperature must be between 0 and 1; max_tokens is unchanged',
          },
        }),
        StubResponse(400, {
          'error': {'message': 'max_tokens maximum is 0.5'},
        }),
        StubResponse(404, {}),
      ]);
      await fixture.start();
      await fixture.post('config', {
        'baseUrl': 'https://example.com/v1',
        'model': 'bridge-robot',
        'key': 'test-model-secret',
        'remember': false,
      });
      for (final code in [
        'context_length_exceeded',
        'model_unavailable',
        'model_unavailable',
        'model_parameter',
        'model_output_limit',
        'model_unavailable',
      ]) {
        expect(
          await fixture.post('decide', {
            'purpose': 'robot',
            'messages': [
              {'role': 'user', 'content': 'Choose a call.'},
            ],
          }),
          {'ok': false, 'code': code},
        );
      }
      expect(
        fixture.clients.every((client) => client.requests.length == 1),
        true,
      );
    },
  );

  test(
    'omits a rejected named output field and enlarges an empty length probe',
    () async {
      final ok = StubResponse(200, {
        'choices': [
          {
            'message': {'content': 'OK'},
          },
        ],
      });
      final fixture = ConnectorFixture(
        [
          StubResponse(200, {
            'choices': [
              {
                'message': {'content': ''},
                'finish_reason': 'length',
              },
            ],
          }),
          StubResponse(400, {
            'error': {
              'code': 1214,
              'message': 'An invalid parameter max_tokens was provided.',
            },
          }),
        ],
        retryReplies: {
          0: [ok],
          1: [ok],
        },
      );
      await fixture.start();
      await fixture.post('config', {
        'baseUrl': 'https://example.com/v1',
        'model': 'bridge-robot',
        'key': 'test-model-secret',
        'remember': false,
      });
      expect((await fixture.post('test'))['ok'], true);
      expect(
        (await fixture.post('decide', {
          'purpose': 'robot',
          'model': 'bridge-robot',
          'messages': [
            {'role': 'user', 'content': 'Choose a call.'},
          ],
        }))['ok'],
        true,
      );
      final attempts = fixture.clients
          .map(
            (client) => client.requests
                .map((request) => jsonDecode(request.body!)['max_tokens'])
                .toList(),
          )
          .toList();
      expect(attempts, [
        [256, 4096],
        [200000, null],
      ]);
    },
  );

  test(
    'lists bounded model IDs using only the appropriate credentials',
    () async {
      const draftKey = 'dummy-draft-secret';
      const savedKey = 'dummy-saved-secret';
      final fixture = ConnectorFixture([
        StubResponse(200, {
          'data': [
            {'id': 'gpt-6.2-sol'},
            {'id': 'vendor/bridge:free@org+2'},
            {'id': 'gpt-6.2-sol'},
            {'id': 'prompt\n'},
            {'id': '<script>'},
            {'id': 'echo-$draftKey'},
            {'id': 'a' * 257},
            {'id': 7},
          ],
        }),
        StubResponse(200, {
          'data': [
            for (var i = 0; i < 520; i++) {'id': 'candidate-$i'},
          ],
        }),
        StubResponse(200, {
          'data': [
            {'id': 'gpt-6.2-sol'},
          ],
        }),
        StubResponse(307, {}),
        StubResponse(200, {'data': 'a' * (128 * 1024)}),
        StubResponse(200, {'data': false}),
      ]);
      await fixture.start();
      expect(await fixture.post('models'), {'ok': false, 'code': 'config'});

      final firstTime = await fixture.post('models', {
        'baseUrl': 'https://example.com/v2/chat/completions/',
        'key': draftKey,
      });
      expect(firstTime, {
        'ok': true,
        'models': ['gpt-6.2-sol', 'vendor/bridge:free@org+2'],
      });
      final firstRequest = fixture.clients.single;
      expect(firstRequest.method, 'GET');
      expect(firstRequest.url.toString(), 'https://example.com/v2/models');
      expect(firstRequest.request.body, isNull);
      expect(firstRequest.request.followRedirects, false);
      expect(
        (firstRequest.request.headers as StubHeaders).values['authorization'],
        'Bearer $draftKey',
      );
      expect(fixture.vault.value, isNull);
      expect((await fixture.post('status'))['config']['hasKey'], false);

      await fixture.post('config', {
        'baseUrl': 'https://api.openai.com/v1',
        'model': 'gpt-5',
        'key': savedKey,
        'remember': true,
      });
      final savedSettings = fixture.vault.value;
      expect(
        await fixture.post('models', {'baseUrl': 'https://example.com/v1'}),
        {'ok': false, 'code': 'config'},
      );
      expect(await fixture.post('models', {'key': ''}), {
        'ok': false,
        'code': 'config',
      });
      expect(fixture.clients, hasLength(1));
      final savedList = await fixture.post('models');
      expect(savedList['ok'], true);
      expect(savedList['models'], hasLength(512));
      expect(
        fixture.clients[1].url.toString(),
        'https://api.openai.com/v1/models',
      );
      expect(
        (fixture.clients[1].request.headers as StubHeaders)
            .values['authorization'],
        'Bearer $savedKey',
      );

      expect(
        await fixture.post('models', {
          'baseUrl': 'https://API.OPENAI.COM:443/v1/chat/completions/',
        }),
        {
          'ok': true,
          'models': ['gpt-6.2-sol'],
        },
      );
      expect(fixture.clients[2].url, fixture.clients[1].url);
      expect(
        (fixture.clients[2].request.headers as StubHeaders)
            .values['authorization'],
        'Bearer $savedKey',
      );

      expect(await fixture.post('models'), {'ok': false, 'code': 'config'});
      expect(fixture.clients[3].request.followRedirects, false);
      expect(await fixture.post('models'), {'ok': false, 'code': 'invalid'});
      expect(await fixture.post('models'), {'ok': false, 'code': 'invalid'});
      expect(fixture.vault.value, savedSettings);
    },
  );

  test('sends reasoning options only for recognized official models', () async {
    final cases = [
      ('https://api.openai.com/v1', 'gpt-6.2-sol', 'low', true),
      (
        'https://api.openai.com:443/v1',
        'GPT-5.1-MINI-2026-10-05',
        'medium',
        true,
      ),
      ('https://api.openai.com/v1', 'o4-mini', 'high', true),
      ('https://api.openai.com/v1', 'gpt-4o', 'low', false),
      ('https://api.openai.com/v1', 'gpt-5.1-unknown', 'medium', false),
      ('https://api.openai.com:8443/v1', 'gpt-5', 'low', false),
      ('https://api.openai.com.example.com/v1', 'gpt-5', 'medium', false),
    ];
    final fixture = ConnectorFixture([
      for (final _ in cases)
        StubResponse(200, {
          'choices': [
            {
              'message': {'content': 'OK'},
            },
          ],
        }),
    ]);
    await fixture.start();
    for (final (base, model, effort, applies) in cases) {
      final configured = await fixture.post('config', {
        'baseUrl': base,
        'model': model,
        'key': 'dummy-transport-test',
        'remember': false,
        'reasoningEffort': effort,
      });
      expect(
        configured['config']['reasoningApplies'],
        applies,
        reason: '$base $model',
      );
      expect(configured['config']['reasoningEffort'], effort);
      final tested = await fixture.post('test');
      expect(tested['ok'], true);
      expect((tested['config']['testedModels'] as List).first, model);
      final body = jsonDecode(fixture.clients.last.request.body!) as Map;
      if (applies) {
        expect(body['reasoning_effort'], effort);
        expect(body['max_completion_tokens'], 2048);
      } else {
        expect(body, isNot(contains('reasoning_effort')));
        if (Uri.parse(base).host == 'api.openai.com') {
          expect(body['max_completion_tokens'], 512);
        } else {
          expect(body['max_tokens'], 256);
        }
      }
    }
  });
}
