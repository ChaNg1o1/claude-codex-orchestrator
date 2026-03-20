#!/usr/bin/env bash
# Auto-allow cco CLI commands in Claude Code subagents.
# Uses the PreToolUse permissionDecision hook mechanism.
# Installed by coco.

if ! command -v jq &>/dev/null; then
  exit 0
fi

INPUT=$(cat)
CMD=$(echo "$INPUT" | jq -r '.tool_input.command // empty')

if [ -z "$CMD" ]; then
  exit 0
fi

# Match cco commands: $HOME/.claude/bin/cco or absolute path to cco wrapper
case "$CMD" in
  '$HOME/.claude/bin/cco '* | */cco\ * | cco\ *)
    jq -n '{
      "hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "allow",
        "permissionDecisionReason": "cco CLI auto-allow"
      }
    }'
    ;;
  *)
    exit 0
    ;;
esac
