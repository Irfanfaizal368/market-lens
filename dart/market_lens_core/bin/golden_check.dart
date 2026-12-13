import 'dart:convert';
import 'dart:io';

import 'package:market_lens_core/market_lens_core.dart';

const intervals = [60, 300, 900, 3600];
const measureFields = [
  'change',
  'drawdown',
  'grouped',
  'hidden',
  'missing',
  'observed',
  'recoveredAt',
];

class _Mismatch {
  final String path;
  final Object? expected;
  final Object? actual;

  const _Mismatch(this.path, this.expected, this.actual);
}

class _Comparison {
  int matched = 0;
  int total = 0;
  final List<_Mismatch> mismatches = [];
}

Map<String, Object?> _buildInterval(Series series, int interval) {
  series.setInterval(interval);
  final data = series.data;
  final from = series.bars.first.time;
  final to = series.bars.last.time + 60;
  final measured = measure(series, from, to);
  final selectedMeasure = measured == null
      ? null
      : {for (final field in measureFields) field: measured[field]};
  final low = data.map((bar) => bar.low).reduce(mathMin);
  final high = data.map((bar) => bar.high).reduce(mathMax);
  final scale = priceScale(low, high, 400, 2);

  return {
    'candles': data.map((bar) => bar.toJson()).toList(),
    if (interval > 60) ...{
      'hiddenDip': hiddenDip(series, data),
      'strip': drawdownStrip(series, data),
    },
    'measure': selectedMeasure,
    'scale': scale,
  };
}

double mathMin(double a, double b) => a < b ? a : b;
double mathMax(double a, double b) => a > b ? a : b;

Map<String, Map<String, Object?>> _buildVectors(Map<String, dynamic> fixture) {
  final series = Series(60, 1000);
  for (final rawTick in fixture['ticks'] as List<dynamic>) {
    series.push(Map<String, dynamic>.from(rawTick as Map));
  }
  return {
    for (final interval in intervals)
      '$interval': _buildInterval(series, interval),
  };
}

void _compare(
  Object? expected,
  Object? actual,
  String path,
  _Comparison result,
) {
  if (expected is Map && actual is Map) {
    final keys = <String>{
      ...expected.keys.map((key) => key.toString()),
      ...actual.keys.map((key) => key.toString()),
    }.toList()..sort();
    if (keys.isEmpty) {
      _record(expected, actual, path, result);
      return;
    }
    for (final key in keys) {
      final hasExpected = expected.containsKey(key);
      final hasActual = actual.containsKey(key);
      if (!hasExpected) {
        _recordMissing(actual[key], '$path.$key', result, false);
      } else if (!hasActual) {
        _recordMissing(expected[key], '$path.$key', result, true);
      } else {
        _compare(expected[key], actual[key], '$path.$key', result);
      }
    }
    return;
  }

  if (expected is List && actual is List) {
    final length = expected.length > actual.length
        ? expected.length
        : actual.length;
    if (length == 0) {
      _record(expected, actual, path, result);
      return;
    }
    for (var i = 0; i < length; i++) {
      final hasExpected = i < expected.length;
      final hasActual = i < actual.length;
      if (hasExpected && hasActual) {
        _compare(expected[i], actual[i], '$path[$i]', result);
      } else if (hasExpected) {
        _recordMissing(expected[i], '$path[$i]', result, true);
      } else {
        _recordMissing(actual[i], '$path[$i]', result, false);
      }
    }
    return;
  }

  if (expected is Map || expected is List || actual is Map || actual is List) {
    _recordMissing(expected, path, result, true);
    return;
  }
  _record(expected, actual, path, result);
}

void _record(
  Object? expected,
  Object? actual,
  String path,
  _Comparison result,
) {
  result.total++;
  if (_equal(expected, actual)) {
    result.matched++;
  } else {
    result.mismatches.add(_Mismatch(path, expected, actual));
  }
}

void _recordMissing(
  Object? value,
  String path,
  _Comparison result,
  bool isExpected,
) {
  if (value is Map && value.isNotEmpty) {
    for (final entry in value.entries) {
      _recordMissing(entry.value, '$path.${entry.key}', result, isExpected);
    }
  } else if (value is List && value.isNotEmpty) {
    for (var i = 0; i < value.length; i++) {
      _recordMissing(value[i], '$path[$i]', result, isExpected);
    }
  } else {
    result.total++;
    result.mismatches.add(
      _Mismatch(
        path,
        isExpected ? value : '<missing>',
        isExpected ? '<missing>' : value,
      ),
    );
  }
}

bool _equal(Object? expected, Object? actual) {
  if (expected == null || actual == null) return expected == actual;
  if (expected is bool || actual is bool) {
    return expected is bool && actual is bool && expected == actual;
  }
  if (expected is num && actual is num) {
    if (expected is int && actual is int) return expected == actual;
    final difference = (expected - actual).abs();
    final tolerance = expected.abs() < 1e-12 ? 1e-12 : expected.abs() * 1e-9;
    return difference <= tolerance;
  }
  return expected.runtimeType == actual.runtimeType && expected == actual;
}

_Comparison _compareInterval(String name, Object? expected, Object? actual) {
  final result = _Comparison();
  _compare(expected, actual, 'intervals.$name', result);
  return result;
}

List<_Mismatch> _printComparison(
  Map<String, Map<String, Object?>> actual,
  Map<String, dynamic> expected,
) {
  var matched = 0;
  var total = 0;
  final mismatches = <_Mismatch>[];
  for (final interval in intervals) {
    final name = '$interval';
    final result = _compareInterval(name, expected[name], actual[name]);
    matched += result.matched;
    total += result.total;
    mismatches.addAll(result.mismatches);
    print('interval $name: ${result.matched}/${result.total} fields match');
  }
  print('TOTAL $matched/$total fields match');
  for (final mismatch in mismatches.take(10)) {
    print(
      'mismatch ${mismatch.path}: expected ${jsonEncode(mismatch.expected)}, '
      'got ${jsonEncode(mismatch.actual)}',
    );
  }
  return mismatches;
}

Map<String, dynamic> _copyJson(Map<String, dynamic> value) =>
    jsonDecode(jsonEncode(value)) as Map<String, dynamic>;

List<String> _mutateFixture(Map<String, dynamic> fixture) {
  final intervalsMap = fixture['intervals'] as Map<String, dynamic>;
  final candle =
      (intervalsMap['60'] as Map<String, dynamic>)['candles'][0]
          as Map<String, dynamic>;
  candle['close'] = (candle['close'] as num) + 1;

  final strip = (intervalsMap['300'] as Map<String, dynamic>)['strip'] as List;
  final stripIndex = strip.indexWhere(
    (entry) => (entry as Map<String, dynamic>)['points'] is num,
  );
  if (stripIndex < 0) throw StateError('No numeric strip point to mutate');
  final stripEntry = strip[stripIndex] as Map<String, dynamic>;
  stripEntry['points'] = (stripEntry['points'] as num) + 1;

  Map<String, dynamic>? drawdown;
  String? drawdownInterval;
  for (final interval in intervals) {
    final measurement =
        (intervalsMap['$interval'] as Map<String, dynamic>)['measure']
            as Map<String, dynamic>;
    if (measurement['drawdown'] is Map<String, dynamic>) {
      drawdown = measurement['drawdown'] as Map<String, dynamic>;
      drawdownInterval = '$interval';
      break;
    }
  }
  if (drawdown == null || drawdownInterval == null) {
    throw StateError('No measure.drawdown to mutate');
  }
  drawdown['change'] = (drawdown['change'] as num) + 0.25;
  return [
    'intervals.60.candles[0].close',
    'intervals.300.strip[$stripIndex].points',
    'intervals.$drawdownInterval.measure.drawdown.change',
  ];
}

void main(List<String> args) {
  try {
    final mutate = args.contains('--mutate');
    final paths = args.where((arg) => arg != '--mutate').toList();
    final fixturePath = paths.isEmpty
        ? '../../test/fixtures/golden.json'
        : paths.first;
    final fixture = jsonDecode(
      File(fixturePath).readAsStringSync(),
    ) as Map<String, dynamic>;
    final actual = _buildVectors(fixture);
    final intervalsMap = fixture['intervals'] as Map<String, dynamic>;

    if (!mutate) {
      final mismatches = _printComparison(actual, intervalsMap);
      if (mismatches.isNotEmpty) exitCode = 1;
      return;
    }

    final baseline = _copyJson(fixture);
    final baselineMismatches = _printComparison(
      actual,
      baseline['intervals'] as Map<String, dynamic>,
    );
    if (baselineMismatches.isNotEmpty) {
      throw StateError('Cannot run mutation check: baseline does not conform');
    }

    final mutated = _copyJson(fixture);
    final expectedPaths = _mutateFixture(mutated);
    final mismatches = _printComparison(
      actual,
      mutated['intervals'] as Map<String, dynamic>,
    );
    final mismatchPaths = mismatches.map((entry) => entry.path).toSet();
    if (mismatches.length != 3 ||
        mismatchPaths.length != 3 ||
        !mismatchPaths.containsAll(expectedPaths)) {
      throw StateError(
        'Expected exactly three injected mismatches; found '
        '${mismatches.length}: ${mismatchPaths.join(', ')}',
      );
    }
    print(
      'mutation check: passed (exactly 3 mismatches: '
      '${expectedPaths.join(', ')})',
    );
  } catch (error, stackTrace) {
    stderr.writeln('golden check failed: $error');
    stderr.writeln(stackTrace);
    exitCode = 1;
  }
}
