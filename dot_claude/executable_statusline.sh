#!/usr/bin/env bash
exec jq -r '
def muted: {calm: "2", warn: "33", crit: "31"};
def prominent: {calm: "1;33", warn: "1;38;5;208", crit: "1;31"};
def plain: {text: ., sgr: muted.calm};

def level($warn; $crit):
  if . >= $crit then "crit" elif . >= $warn then "warn" else "calm" end;

def until_reset:
  (. - now) as $seconds
  | if $seconds >= 86400 then "\($seconds / 86400 | ceil)d"
    elif $seconds >= 3600 then "\($seconds / 3600 | ceil)h"
    else "\([$seconds / 60 | ceil, 1] | max)m" end;

def dollars:
  (. * 100 | round) as $cents
  | "$\($cents / 100 | floor).\($cents % 100 + 100 | tostring | .[1:])";

def home_relative($home):
  if . == $home then "~"
  elif startswith($home + "/") then "~" + .[($home | length):]
  else . end;

def context:
  (.current_usage // {}
    | (.input_tokens // 0) + (.cache_creation_input_tokens // 0) + (.cache_read_input_tokens // 0)) as $tokens
  | (.context_window_size // 0) as $size
  | { text: ("\($tokens / 1000 | round)k"
        + if $size > 0 then " (\($tokens * 100 / $size | round)%)" else "" end),
      sgr: prominent[$tokens | level(150000; 300000)] };

def usage:
  ({key: "five_hour", label: "5h"}, {key: "seven_day", label: "7d"}) as $window
  | .[$window.key] // empty
  | (.used_percentage | round) as $used
  | ($used | level(70; 90)) as $level
  | { text: ("\($window.label) \($used)%"
        + if $level != "calm" and .resets_at then " ↻ \(.resets_at | until_reset)" else "" end),
      sgr: muted[$level] };

def spend:
  [.rate_limits | usage] as $usage
  | if ($usage | length) > 0 then $usage[]
    else .cost.total_cost_usd // empty | dollars | plain end;

def model:
  [.model.display_name, .effort.level, (select(.fast_mode) | "fast")]
  | map(select(. != null)) | join(" • ");

def separated($separator): [.[0], (.[1:][] | $separator, .)];
def width: map(.text | length) | add // 0;
def render: map("\u001b[\(.sgr)m\(.text)\u001b[0m") | join("");

(" · " | plain) as $separator
| (model | plain) as $model
| ($ENV.COLUMNS | if . then tonumber - 4 else null end) as $room
| [(.context_window // {} | context), spend] as $facts
| (.workspace.current_dir // .cwd | home_relative($ENV.HOME)) as $path
| [$path, ($path | split("/") | last)]
| map([plain] + $facts | separated($separator))
| if $room == null then .[0] + [$separator, $model]
  else
    (first(.[] | select(width + 2 + ($model.text | length) <= $room)) // null) as $fit
    | if $fit then
        $fit + [(" " * ($room - ($fit | width) - ($model.text | length)) | plain), $model]
      else .[-1] + [$separator, $model] end
  end
| render'
