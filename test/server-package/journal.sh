# Sourced by check-in-systemd.sh, whose `inside` and `fail` it uses, and by test/log-audit.test.ts with stand-ins.
#
# journal_lacks <text> <failure>: fails with <failure> when the server's journal holds the text. The journal is read whole
# before it is looked in: piped into grep -q, which ends at the first match, journalctl would end by SIGPIPE, and under
# pipefail a text that was found would count as one that was not. A journal that cannot be read, or without the line that
# says the server is available, proves nothing and fails too.
journal_lacks() {
  local journal
  journal=$(inside journalctl --unit openskyframe.service --all --no-pager) || fail "the server's journal could not be read"
  grep -F "is available at" <<<"$journal" >/dev/null || fail "the server's journal holds no line of the server"
  if grep -F -- "$1" <<<"$journal" >/dev/null; then fail "$2"; fi
}
