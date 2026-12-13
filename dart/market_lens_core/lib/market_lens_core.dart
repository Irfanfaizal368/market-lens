import 'dart:math' as math;

int bucket(int time, int step) => (time / step).floor() * step;

int lowerBound(List<Candle> bars, int time) {
  var left = 0;
  var right = bars.length;
  while (left < right) {
    final mid = (left + right) >> 1;
    if (bars[mid].time < time) {
      left = mid + 1;
    } else {
      right = mid;
    }
  }
  return left;
}

class Candle {
  int time;
  double open;
  double high;
  double low;
  double close;
  int revision;

  Candle({
    required this.time,
    required this.open,
    required this.high,
    required this.low,
    required this.close,
    this.revision = 0,
  });

  Candle copy({int? time}) => Candle(
    time: time ?? this.time,
    open: open,
    high: high,
    low: low,
    close: close,
    revision: revision,
  );

  Map<String, Object?> toJson() => {
    'time': time,
    'open': open,
    'high': high,
    'low': low,
    'close': close,
    'revision': revision,
  };
}

class _OrderTuple {
  final num time;
  final num sequence;
  final num price;

  const _OrderTuple(this.time, this.sequence, this.price);
}

int _compareTuple(_OrderTuple a, _OrderTuple b) {
  if (a.time < b.time) return -1;
  if (a.time > b.time) return 1;
  if (a.sequence < b.sequence) return -1;
  if (a.sequence > b.sequence) return 1;
  if (a.price < b.price) return -1;
  if (a.price > b.price) return 1;
  return 0;
}

class _TickIdentity {
  final int time;
  final int sequence;
  final double price;

  const _TickIdentity(this.time, this.sequence, this.price);

  @override
  bool operator ==(Object other) =>
      other is _TickIdentity &&
      time == other.time &&
      sequence == other.sequence &&
      price == other.price;

  @override
  int get hashCode => Object.hash(time, sequence, price);
}

class _Clock {
  _OrderTuple first;
  _OrderTuple last;
  final Set<_TickIdentity> seen = {};

  _Clock(this.first, this.last);
}

class Series {
  final int step;
  final int capacity;
  int interval;
  final List<Candle> bars = [];
  final Map<int, _Clock> clocks = {};
  final Set<int> revised = {};
  List<Candle> grouped = [];
  int? formingSnapshot;
  Candle? updatedBar;

  Series([this.step = 60, this.capacity = 50000]) : interval = step {
    if (step <= 0 || capacity <= 0) {
      throw RangeError('Invalid series size');
    }
  }

  List<Candle> get data => interval == step ? bars : grouped;

  bool push(Map<String, dynamic> input) {
    updatedBar = null;
    final rawTime = input['time'];
    final rawPrice = input['price'];
    if (rawTime is! num || rawPrice is! num) {
      throw ArgumentError('Expected a tick with numeric time and price');
    }
    final inputTime = rawTime.toInt();
    final price = rawPrice.toDouble();
    final time = bucket(inputTime, step);
    if (bars.length == capacity && time < bars.first.time) return false;

    final at = lowerBound(bars, time);
    final old = at < bars.length && bars[at].time == time ? bars[at] : null;
    final sequenceValue = input['sequence'] ?? 0;
    if (sequenceValue is! num || sequenceValue != sequenceValue.toInt()) {
      throw ArgumentError('Invalid tick sequence');
    }
    final sequence = sequenceValue.toInt();
    final stamp = _OrderTuple(inputTime, sequence, price);
    final identity = _TickIdentity(inputTime, sequence, price);
    final hadClock = clocks.containsKey(time);
    final historical = old != null && !hadClock && time != formingSnapshot;
    final clock =
        clocks[time] ??
        _Clock(
          old != null ? _OrderTuple(time, double.negativeInfinity, 0) : stamp,
          historical ? _OrderTuple(time + step, double.infinity, 0) : stamp,
        );
    if (clock.seen.contains(identity)) return false;
    clock.seen.add(identity);

    final earlier = _compareTuple(stamp, clock.first) < 0;
    final later =
        (!hadClock && !historical) || _compareTuple(clock.last, stamp) < 0;
    final next = Candle(
      time: time,
      open: old == null || earlier ? price : old.open,
      high: math.max(old?.high ?? price, price).toDouble(),
      low: math.min(old?.low ?? price, price).toDouble(),
      close: later ? price : old!.close,
      revision: (old?.revision ?? 0) + 1,
    );
    if (earlier) clock.first = stamp;
    if (later) clock.last = stamp;
    clocks[time] = clock;

    final changed = old == null || !_samePrices(old, next);
    if (input['revised'] == true ||
        (old != null && changed && at < bars.length - 1)) {
      revised.add(time);
    }
    if (old == null) {
      bars.insert(at, next);
    } else {
      bars[at] = next;
    }
    if (bars.length > capacity) {
      final dropped = bars.removeAt(0);
      clocks.remove(dropped.time);
      revised.remove(dropped.time);
      _refreshGroup(dropped.time);
    }
    _refreshGroup(time);
    updatedBar = next;
    return changed;
  }

  void setInterval(int nextInterval) {
    if (nextInterval <= 0 || nextInterval % step != 0) {
      throw RangeError('Expected a multiple of the base interval');
    }
    if (interval == nextInterval) return;
    interval = nextInterval;
    grouped = _aggregate(nextInterval);
  }

  List<Candle> _aggregate(int targetInterval) {
    if (step == targetInterval) return [];
    final result = <Candle>[];
    for (final bar in bars) {
      final time = bucket(bar.time, targetInterval);
      if (result.isNotEmpty && result.last.time == time) {
        _merge(result.last, bar);
      } else {
        result.add(bar.copy(time: time));
      }
    }
    return result;
  }

  void _refreshGroup(int time) {
    if (interval == step) return;
    final start = bucket(time, interval);
    final at = lowerBound(grouped, start);
    var pos = lowerBound(bars, start);
    Candle? result;
    while (pos < bars.length && bars[pos].time < start + interval) {
      final bar = bars[pos++];
      if (result == null) {
        result = bar.copy(time: start);
      } else {
        _merge(result, bar);
      }
    }
    final replace = at < grouped.length && grouped[at].time == start;
    if (result != null) {
      if (replace) {
        grouped[at] = result;
      } else {
        grouped.insert(at, result);
      }
    } else if (replace) {
      grouped.removeAt(at);
    }
  }
}

bool _samePrices(Candle a, Candle b) =>
    a.open == b.open &&
    a.close == b.close &&
    a.high == b.high &&
    a.low == b.low;

void _merge(Candle group, Candle bar) {
  group.high = math.max(group.high, bar.high).toDouble();
  group.low = math.min(group.low, bar.low).toDouble();
  group.close = bar.close;
}

Map<String, Object?> _confidence(
  Series source,
  int from,
  int to,
  bool provisionalLast,
) {
  final bars = source.bars;
  final start = math.max(from, bars.first.time).toInt();
  final end = math.min(to, bars.last.time + source.step).toInt();
  final left = lowerBound(bars, start);
  final right = lowerBound(bars, end);
  var corrected = 0;
  for (var i = left; i < right; i++) {
    if (source.revised.contains(bars[i].time)) corrected++;
  }
  return {
    'revisedMinutes': corrected * source.step / 60,
    'gapMinutes': (end - start - (right - left) * source.step) / 60,
    'provisionalLast': provisionalLast,
  };
}

Map<String, Object?> analyze(
  List<Candle> bars,
  int provisionalTime,
  Series source, [
  int? width,
]) {
  Candle? peak;
  Map<String, Object?>? drawdown;
  Map<String, Object?>? widest;
  var high = double.negativeInfinity;
  var low = double.infinity;

  for (final bar in bars) {
    high = math.max(high, bar.high).toDouble();
    low = math.min(low, bar.low).toDouble();
    final spread = bar.high - bar.low;
    if (bar.time < provisionalTime &&
        (widest == null || spread > (widest['spread'] as double))) {
      widest = {
        'time': bar.time,
        'high': bar.high,
        'low': bar.low,
        'spread': spread,
      };
    }
    if (peak == null || bar.close >= peak.close) peak = bar;
    if (peak.close <= 0) continue;
    final drop = (bar.close - peak.close) / peak.close;
    final previousChange = (drawdown?['change'] as num?)?.toDouble() ?? 0;
    if (drop < previousChange) {
      drawdown = {
        'change': drop,
        'from': peak.time,
        'to': bar.time,
        'start': peak.close,
        'end': bar.close,
      };
    }
  }

  final open = bars.isEmpty ? null : bars.first.open;
  final change = open == null || open == 0
      ? null
      : (bars.last.close - open) / open.abs();
  final measurementWidth = width ?? source.step;
  if (drawdown != null) {
    final last = bars.last.time;
    drawdown['confidence'] = _confidence(
      source,
      bars.first.time,
      last + measurementWidth,
      last == provisionalTime,
    );
  }
  if (widest != null) {
    widest['confidence'] = _confidence(
      source,
      widest['time']! as int,
      (widest['time']! as int) + measurementWidth,
      false,
    );
  }
  return {
    'count': bars.length,
    'high': bars.isEmpty ? null : high,
    'low': bars.isEmpty ? null : low,
    'change': change,
    'drawdown': drawdown,
    'widest': widest,
  };
}

Map<String, Object?>? hiddenDip(Series series, List<Candle> visible) {
  final interval = series.interval;
  final step = series.step;
  final bars = series.bars;
  if (interval == step || visible.isEmpty) return null;
  final latest = series.data.last.time;
  final count = interval ~/ step;
  Map<String, Object?>? best;

  for (final bar in visible) {
    if (bar.time >= latest || bar.close <= bar.open || bar.open <= 0) continue;
    final start = lowerBound(bars, bar.time);
    final end = start + count;
    if (end > bars.length || bars[end - 1].time != bar.time + interval - step) {
      continue;
    }
    final stats = analyze(bars.sublist(start, end), latest, series);
    final drawdown = stats['drawdown'] as Map<String, Object?>?;
    final previousChange =
        (best?['drawdown'] as Map<String, Object?>?)?['change'] as num?;
    if (drawdown != null &&
        (best == null || (drawdown['change']! as num) < previousChange!)) {
      best = {
        'time': bar.time,
        'high': bar.high,
        'low': bar.low,
        'change': stats['change'],
        'drawdown': drawdown,
        'confidence': drawdown['confidence'],
      };
    }
  }
  return best;
}

Map<String, Object?>? measure(Series series, int from, int to) {
  final bars = series.bars;
  final step = series.step;
  final interval = series.interval;
  if (to <= from || from % step != 0 || to % step != 0) {
    throw RangeError('Expected an aligned measurement range');
  }
  final start = lowerBound(bars, from);
  final end = lowerBound(bars, to);
  if (start == end) return null;
  final samples = bars.sublist(start, end);
  final base = analyze(samples, bars.last.time, series);
  final baseDrawdown = base['drawdown'] as Map<String, Object?>?;
  var grouped = baseDrawdown;
  if (interval != step) {
    final closes = <Candle>[];
    for (var i = 0; i < samples.length; i++) {
      if (i == samples.length - 1 ||
          bucket(samples[i].time, interval) !=
              bucket(samples[i + 1].time, interval)) {
        closes.add(samples[i]);
      }
    }
    final groupedStats = analyze(closes, bars.last.time, series);
    grouped = groupedStats['drawdown'] as Map<String, Object?>?;
    if (grouped != null) grouped['confidence'] = baseDrawdown?['confidence'];
  }
  Map<String, Object?>? recovered;
  if (baseDrawdown != null) {
    for (final bar in samples) {
      if (bar.time > (baseDrawdown['to']! as int) &&
          bar.close >= (baseDrawdown['start']! as num)) {
        recovered = {'time': bar.time};
        break;
      }
    }
  }
  final first = samples.first.time;
  final last = samples.last.time;
  final groupedChange = (grouped?['change'] as num?)?.toDouble() ?? 0;
  final dropChange = (baseDrawdown?['change'] as num?)?.toDouble() ?? 0;
  return {
    'from': from,
    'to': to,
    'first': first,
    'last': last,
    'step': step,
    'observed': samples.length,
    'missing': (last - first) / step + 1 - samples.length,
    'provisional': end == bars.length,
    'change': base['change'],
    'drawdown': baseDrawdown,
    'grouped': grouped,
    'hidden': groupedChange - dropChange,
    'recoveredAt': recovered?['time'],
  };
}

List<Map<String, Object?>> drawdownStrip(Series series, List<Candle> visible) {
  final bars = series.bars;
  final interval = series.interval;
  final step = series.step;
  final latest = bars.last.time;
  return visible.map((bar) {
    final provisional = latest < bar.time + interval;
    final lastExpected = provisional ? latest : bar.time + interval - step;
    final start = lowerBound(bars, bar.time);
    final end = start + (lastExpected - bar.time) ~/ step + 1;
    if (end > bars.length || bars[end - 1].time != lastExpected) {
      return {'time': bar.time, 'points': null, 'provisional': provisional};
    }
    final stats = analyze(bars.sublist(start, end), latest, series);
    final drawdown = stats['drawdown'] as Map<String, Object?>?;
    return {
      'time': bar.time,
      'points': drawdown == null ? 0 : -100 * (drawdown['change']! as num),
      'provisional': provisional,
    };
  }).toList();
}

Map<String, Object?> priceScale(
  double low,
  double high,
  int height,
  int precision,
) {
  final minTick = math.pow(10, -precision).toDouble();
  final padding = math.max(
    math.max((high - low) * 0.12, high.abs() * 0.00005),
    minTick * 3,
  );
  final raw = (high - low + 2 * padding) / math.max(2, (height / 62).floor());
  final power = math.pow(10, (math.log(raw) / math.ln10).floor()).toDouble();
  const choices = [1.0, 2.0, 2.5, 5.0, 10.0];
  final selected = choices.firstWhere((value) => value * power >= raw);
  final step = math.max(minTick, selected * power).toDouble();
  final min = low - padding;
  final max = high + padding;
  final start = (min / step).ceil();
  final ticks = <double>[];
  for (var i = 0; i < 100; i++) {
    final value = (start + i) * step;
    if (value > max) break;
    ticks.add(value);
  }
  return {'min': min, 'max': max, 'ticks': ticks};
}
