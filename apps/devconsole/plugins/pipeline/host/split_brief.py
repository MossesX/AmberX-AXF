"""The text blocks the splitter (Fable) is given about speed (build p-a22af5e9, Dec 31 2026).

Brett, Dec 31 2026 (voice): "Let's make a quick splitter build. That makes him break it down into more steps that can
run side by side, and split files if it needs to. Do everything you can think of. This pipeline should take up all the
slots. I need speed. I need it to be faster. Period."

Each function returns one block of the split prompt; splitter.py only puts them in (a later step of this build does
that). Tested word for word by host/test_split_brief.py.
"""
from __future__ import annotations

DEFAULT_SLOTS = 6
STEP_MINUTES = "10 to 15 minutes"
QUICK_CHECK_LIMIT = "one minute at most"


def goal_text(slots: int = DEFAULT_SLOTS) -> str:
    """The goal in numbers: every slot full from the first minute, the longest chain as short as it can be."""
    slots = max(1, int(slots or DEFAULT_SLOTS))
    return (
        f"The goal, in numbers: the pipeline has {slots} slots. Keep all {slots} slots full from the first minute, "
        "and make the longest chain of steps (each step waiting on the one before it) as short as it can be. "
        f"A step is about {STEP_MINUTES} of work with one clear result; a bigger step is cut into smaller ones. "
        "Make as many steps as that takes: the count of the plan's steps is no limit. "
        "Nothing of the plan is dropped: every part of every plan step is in some step of the split."
    )


def shapes_first_text() -> str:
    """Shapes first: one short step makes the shared thing, the rest start right after it."""
    return (
        "Shapes first. When several steps need the same thing (a data shape, a command name, a function), one short "
        "first step makes just that thing, and all the others start right after it instead of waiting for a whole "
        "finished step. The steps that use it wait only for that short step."
    )


def waits_text() -> str:
    """Real waits only, and the splitter's own say on small plans and shared files."""
    return (
        "A step waits only for work it really cannot start without, and the split names that exact thing (the "
        "function, the data shape, the file a step creates). \"Same screen\", \"same topic\" and \"same file\" are "
        "not reasons. Steps that change different parts of the same file may start at the same time: the pipeline "
        "puts their work together. A big file that many steps want is split first, in a short step of its own, and "
        "the steps then work in the new smaller files. "
        "A plan that really is small is left small, and the split says so. A one-line fix stays one step."
    )


def quick_check_text() -> str:
    """Tests run once, at the end; the splitter decides everything else and needs nobody's yes for it."""
    return (
        "Tests run once, at the end, in CI. A step runs no tests. "
        "You decide, and need nobody's yes for it: how many steps, which files to split, what runs side by side, and "
        "whether a step gets a quick check after all. Give a quick check only where a mistake would make the steps "
        "behind it build on something broken (the short first step that makes a shared shape, or a big file being "
        f"split): the tests of just those files, {QUICK_CHECK_LIMIT}. Every other step has \"quickCheck\": null. "
        "The split log says which steps got one and why."
    )


def split_step_schema_note() -> str:
    """The new field every step of a split may carry."""
    return (
        "Every step of the split may carry \"quickCheck\": null, or {\"files\": [paths], \"why\": \"one line\"}. "
        "null (the usual) means the step runs no tests. An object names the test files of just the files the step "
        f"changes, run for {QUICK_CHECK_LIMIT} when the step ends, and \"why\" says in one line what the steps behind "
        "it would build on if it were broken. A step never asks for the whole set of tests."
    )


def all_texts(slots: int = DEFAULT_SLOTS) -> list[str]:
    """Every block, in the order the split prompt shows them."""
    return [goal_text(slots), shapes_first_text(), waits_text(), quick_check_text(), split_step_schema_note()]
