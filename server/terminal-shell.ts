/**
 * The start script of an Open in terminal tab (invariant 1537): the developer's own shell, with their own start-up
 * files, plus hooks that write when the ask's command starts and ends. Written beside the runs (server/terminal-runs.ts).
 *
 * Which line it is comes from the shell, never from a guess (`only-the-line-that-ran-is-reported`): zsh hands it over; bash
 * has only its history, which is believed when the line just went into it. One it kept out (typed after a space, HISTIGNORE,
 * history off) is unknown, unless the card's Run typed it: the worker leaves those words in `typed` right before, and the
 * next line that starts takes them.
 *
 * Only a line that holds the asked program's name is written down. Of anything else typed in the tab only the time is
 * (`other`), so a tab the developer went on in is never closed for them. When the run's
 * folder is gone the hooks do nothing. A bash without PS0 (before 4.4, macOS's own) never writes a start, so nothing
 * is reported there and the tab works as before.
 */
const LAUNCH = String.raw`#!/bin/sh
# launch.sh <run folder> <program> <tab name>. Paseo titles a tab after the program that started it, this script,
# until something sets a title.
printf '\033]2;%s\007' "$(printf %s "$3" | tr -d '[:cntrl:]')"
here=$(cd "$(dirname "$0")" && pwd)
export FU_DIR="$1" FU_WORD="$2" FU_HERE="$here"
case "$SHELL" in
  */bash) exec "$SHELL" --rcfile "$here/rc.bash" -i ;;
  */zsh) export FU_ZDOTDIR="$ZDOTDIR"; ZDOTDIR="$here/zsh" exec "$SHELL" -i ;;
esac
unset FU_DIR FU_WORD FU_HERE
exec "$SHELL" -i
`;
const BASH = String.raw`[ -f ~/.bashrc ] && . ~/.bashrc
__fu_dir=$FU_DIR; __fu_word=$FU_WORD; unset FU_DIR FU_WORD FU_HERE
__fu_ms() { local t=$EPOCHREALTIME; if [ -n "$t" ]; then t=$(printf %s "$t" | tr -d .,); printf %s "$(expr "$t" / 1000)"; else printf %s "$(date +%s)000"; fi; }
__fu_num() { HISTTIMEFORMAT= builtin history 1 | sed -n '1s/^ *\([0-9][0-9]*\).*/\1/p'; }
__fu_start() { [ -f "$__fu_dir/events" ] || return 0; local c=
  if [ -f "$__fu_dir/typed" ]; then c=$(<"$__fu_dir/typed"); command rm -f "$__fu_dir/typed"; fi
  if [ "$(__fu_num)" != "$__fu_n" ]; then c=$(HISTTIMEFORMAT= builtin history 1 | sed '1s/^ *[0-9]*[* ] //'); fi
  case "$c" in *"$__fu_word"*) printf 'start %s %s\n' "$(__fu_ms)" "$(printf %s "$c" | base64 | tr -d '\n')" 2>/dev/null >> "$__fu_dir/events" ;;
    *) printf 'other %s\n' "$(__fu_ms)" 2>/dev/null >> "$__fu_dir/events" ;; esac; }
__fu_prompt() { local s=$?
  if [ -f "$__fu_dir/events" ]; then case "$(tail -n 1 "$__fu_dir/events")" in
    start*) printf 'end %s %s\n' "$(__fu_ms)" "$s" 2>/dev/null >> "$__fu_dir/events" ;;
    '') printf 'ready %s %s\n' "$(__fu_ms)" "$$" 2>/dev/null >> "$__fu_dir/events" ;; esac; fi
  return $s; }
# Last of all prompt commands: one of theirs may read the history file again.
__fu_seen() { __fu_n=$(__fu_num); }
# A line typed twice in a row counts as a new one in this tab; one typed after a space still stays out of the history.
case ":$HISTCONTROL:" in *:ignorespace:*|*:ignoreboth:*) HISTCONTROL=ignorespace ;; *) HISTCONTROL= ;; esac
PS0='$(__fu_start)'"$PS0"
case "$(declare -p PROMPT_COMMAND 2>/dev/null)" in
  "declare -a"*) PROMPT_COMMAND=(__fu_prompt "${"$"}{PROMPT_COMMAND[@]}" __fu_seen) ;;
  *) PROMPT_COMMAND="__fu_prompt${"$"}{PROMPT_COMMAND:+;$PROMPT_COMMAND}"$'\n'__fu_seen ;;
esac
`;
const ZSH = String.raw`typeset -g __fu_dir=$FU_DIR __fu_word=$FU_WORD __fu_active=0; unset FU_DIR FU_WORD FU_HERE
if [[ -n "$FU_ZDOTDIR" ]]; then export ZDOTDIR=$FU_ZDOTDIR; else unset ZDOTDIR; fi
unset FU_ZDOTDIR
[[ -f ${"$"}{ZDOTDIR:-$HOME}/.zshenv ]] && source ${"$"}{ZDOTDIR:-$HOME}/.zshenv
zmodload zsh/datetime; autoload -Uz add-zsh-hook
__fu_ms() { printf %d $(( EPOCHREALTIME * 1000 )) }
__fu_preexec() { [[ -f $__fu_dir/events ]] || return 0; local c=$1 t=
  if [[ -f $__fu_dir/typed ]]; then t=$(<$__fu_dir/typed); command rm -f $__fu_dir/typed; fi; [[ -n "$c" ]] || c=$t
  [[ "$c" == *"$__fu_word"* ]] || { print -r -- "other $(__fu_ms)" >> $__fu_dir/events; return 0 }; __fu_active=1; print -r -- "start $(__fu_ms) $(printf %s "$c" | base64 | tr -d '\n')" >> $__fu_dir/events }
__fu_precmd() { local s=$?; [[ -f $__fu_dir/events ]] || return 0
  if (( __fu_active )); then __fu_active=0; print -r -- "end $(__fu_ms) $s" >> $__fu_dir/events
  elif [[ ! -s $__fu_dir/events ]]; then print -r -- "ready $(__fu_ms) $$" >> $__fu_dir/events; fi }
add-zsh-hook preexec __fu_preexec; precmd_functions=(__fu_precmd $precmd_functions)
`;
/** Each file of the start script, by its path in the folder. */
export const SHELL_FILES: Readonly<Record<string, string>> = { "launch.sh": LAUNCH, "rc.bash": BASH, "zsh/.zshenv": ZSH };
