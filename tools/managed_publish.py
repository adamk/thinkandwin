"""Cooperative macOS publisher. The release controller supplies signature and
gate verification. No CLI, credentials, signing or installation entry point."""
import contextlib
import json
import os
import tempfile


def members(path, previous=False):
    if path.resolve(strict=True) != path or not path.is_dir():
        raise ValueError('Unsafe slot')
    names = {p.name for p in path.iterdir()}
    if previous and '.DS_Store' in names:
        names.remove('.DS_Store')
    if names != {'.thinkandwin-update', 'build.sig'}:
        raise ValueError('Unexpected slot members')
    for p in path.iterdir():
        if p.is_symlink() or (p.name == '.thinkandwin-update' and not p.is_dir()):
            raise ValueError('Unsafe slot member')
        if p.name != '.thinkandwin-update' and (not p.is_file() or p.stat().st_nlink != 1):
            raise ValueError('Unsafe file')


def authorize(api, app, slot, incoming, installed_copy, policy, digest, verify):
    """Called under the slot lock. Pending and installed rollback are distinct."""
    require, version = api['require'], api['version']
    metadata, beta = api['metadata'], api['beta']
    before, pending, after = policy['installed_version'], policy['prior_version'], policy['version']
    require(beta(before) >= 56 and beta(before) <= beta(pending) < beta(after))
    require(version(app) == before and digest(app) == policy['installed'])
    require(metadata(app)['protocol'] == api['PROTOCOL'])
    for directory, identity, label in (
        (installed_copy, 'installed', before), (slot, 'staged', pending), (incoming, 'candidate', after)
    ):
        members(directory, directory != incoming)
        verify(directory, policy[identity], label)
    old, new = slot/api['BUNDLE'], incoming/api['BUNDLE']
    if before == pending:
        require(policy['installed'] == policy['staged'])
    else:
        api['validate'](app, slot, old, digest)
    require(metadata(old)['version'] < metadata(new)['version'])
    require(metadata(new)['protocol'] == api['PROTOCOL'])
    route = api['validate'](app, slot, new, digest)
    require(route['rehearsal'] == policy['rehearsal'])


def marker(path, payload, parent_fd):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        stream.write(json.dumps(payload, sort_keys=True).encode())
        stream.flush()
        os.fsync(stream.fileno())
    os.link(stream.name, path)
    os.unlink(stream.name)
    os.fsync(parent_fd)


@contextlib.contextmanager
def exchange(api, slot, incoming, previous, swap, preflight, restore):
    """Publish one complete directory, retaining the displaced signed pair.
    Do not expose a swap to clients before the controller certifies it."""
    with api['locked'](slot) as fd:
        members(slot, True)
        members(incoming)
        if os.path.lexists(previous) or slot.stat().st_dev != incoming.stat().st_dev:
            raise ValueError('Rollback target or volume mismatch')
        api['require'](previous.parent == incoming.parent and slot != incoming)
        preflight()
        before, after = slot.stat().st_ino, incoming.stat().st_ino
        flag = api['hold'](slot)
        marker(flag, dict(before=before, after=after), fd)
        try:
            swap(slot, incoming)
            api['require']((slot.stat().st_ino, incoming.stat().st_ino) == (after, before))
            yield
            api['require']((slot.stat().st_ino, incoming.stat().st_ino) == (after, before))
            api['require'](not os.path.lexists(previous))
            incoming.rename(previous)
        except BaseException:
            if os.path.lexists(previous) and not os.path.lexists(incoming):
                previous.rename(incoming)
            if (slot.stat().st_ino, incoming.stat().st_ino) == (after, before):
                swap(slot, incoming)
            api['require']((slot.stat().st_ino, incoming.stat().st_ino) == (before, after))
            restore()
            flag.unlink()
            os.fsync(fd)
            raise
        os.fsync(fd)
        flag.unlink()
        os.fsync(fd)


def recover(api, slot, incoming, previous, swap, verify_before, verify_after):
    """Explicit recovery after process death, under the same lock. Only undo
    the recorded swap after authenticating BOTH generations against the review."""
    flag = api['hold'](slot)
    with api['locked'](slot, recovering=True) as fd:
        api['require'](flag.is_file() and not flag.is_symlink() and flag.stat().st_nlink == 1)
        state = json.loads(flag.read_bytes())
        api['require'](os.path.lexists(previous) != os.path.lexists(incoming))
        other = previous if os.path.lexists(previous) else incoming
        members(slot, True)
        members(other, True)
        pair = slot.stat().st_ino, other.stat().st_ino
        expected = state['before'], state['after']
        if pair == expected[::-1]:
            verify_before(other)
            verify_after(slot)
            swap(other, slot)
            api['require']((slot.stat().st_ino, other.stat().st_ino) == expected)
        else:
            api['require'](pair == expected)
        verify_before(slot)
        verify_after(other)
        os.fsync(fd)
        flag.unlink()
        os.fsync(fd)
