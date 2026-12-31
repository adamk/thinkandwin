"""Managed macOS update protocol. Embedded in the executable, never loaded from the slot."""
import contextlib
import fcntl
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys

RES = Path('Contents/Resources')
BUNDLE = '.thinkandwin-update'
PROTOCOL = 'atomic-slot-v1'


def require(ok):
    if not ok:
        raise ValueError('Unverified update transition')


def beta(label):
    match = re.fullmatch(r'0\.1\.0-beta\.5\.([1-9][0-9]{0,8})', label)
    require(match)
    return int(match[1])


def version(bundle):
    return plistlib.loads((bundle/'Contents/Info.plist').read_bytes())['CFBundleShortVersionString']


def metadata(bundle):
    meta = json.loads((bundle/RES/'release.json').read_bytes())
    require(type(meta['version']) is int and meta['version'] > 0)
    return meta


def transition(app, slot, candidate, digest, proof):
    """Bind a direct-upgrade rehearsal to the actual installed and target builds."""
    current, target = metadata(app), metadata(candidate)
    start, end = version(app), version(candidate)
    require(current['protocol'] == target['protocol'] == PROTOCOL and beta(start) >= 56)
    require(current['folder'] == target['folder'] == str(slot))
    require(current['version'] < target['version'] and beta(start) < beta(end))
    require(re.fullmatch('[0-9a-f]{64}', proof))
    return dict(protocol=PROTOCOL, installed=digest(app), prior=start, target=end,
                generation=current['version'], rehearsal=proof)


def validate(app, slot, candidate, digest):
    route = metadata(candidate)['upgrade']
    require(route == transition(app, slot, candidate, digest, route['rehearsal']))
    return route


def hold(slot):
    return slot.parent / ('.' + slot.name + '.publishing')


@contextlib.contextmanager
def locked(slot, *, recovering=False):
    # The parent inode stays put when the entire signed pair changes places.
    require(slot.is_absolute() and slot.resolve(strict=True) == slot and slot.is_dir())
    fd = os.open(slot.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        require(os.path.samestat(os.fstat(fd), slot.parent.stat()))
        require(os.path.lexists(hold(slot)) == recovering and slot.resolve(strict=True) == slot)
        yield fd
    finally:
        os.close(fd)


def selected(app, slot, running, digest, check):
    """The pinned adapter authenticates the pair before its metadata is trusted."""
    require(metadata(app)['protocol'] == PROTOCOL and beta(running) >= 56)
    require(version(app) == running and metadata(app)['folder'] == str(slot))
    candidate = slot / BUNDLE
    require(candidate.is_dir() and not candidate.is_symlink())
    sig = slot/'build.sig'
    require(sig.is_file() and not sig.is_symlink() and sig.stat().st_nlink == 1)
    offer = check()
    if not offer:
        require(digest(app) == digest(candidate))
        return None
    require(offer == version(candidate) and metadata(candidate)['protocol'] == PROTOCOL)
    return validate(app, slot, candidate, digest)


def run(app, running, args):
    # Only the installed, signed executable supplies the path and running version.
    require(args in (['check'], ['launch']) or (len(args) == 2 and args[0] == 'apply'))
    resources = app/RES
    require(resources == Path.cwd() and app.resolve(strict=True) == app)
    slot = Path(metadata(app)['folder'])
    with locked(slot) as fd:
        import runpy
        adapter = runpy.run_path(str(resources/'local_update.py'))
        require(adapter['APP'] == app)
        adapter['verify'](app)
        command = ['/bin/sh', str(resources/'updater')]
        def check():
            return subprocess.check_output(command + ['check'], text=True).strip()
        route = selected(app, slot, running, adapter['digest'], check)
        if not route:
            require(args[0] != 'apply')
            return
        target = route['target']
        if args == ['check']:
            print(target)
            return
        if args == ['launch']:
            # A skipped release always requires the interactive trading guards.
            if beta(target) != beta(running) + 1:
                return
        else:
            require(args[1] == target)
        # Keep ownership through the original installer's copy, signature checks,
        # atomic install and rollback, even if the UI process disappears.
        os.set_inheritable(fd, True)
        os.execv(command[0], command + ['apply', target])


if __name__ == '__main__':
    run(Path(sys.argv[1]), sys.argv[2], sys.argv[3:])
