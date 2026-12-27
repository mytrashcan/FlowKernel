"""Require completed main-branch evidence for the commit being published."""
import argparse
import json
import re
import subprocess
import sys


WORKFLOWS = ('quality.yml', 'docker.yml', 'migration.yml', 'pilot.yml')


def evidence(rows, revision):
    if not re.fullmatch('[0-9a-f]{40}', revision):
        raise ValueError('Expected a full commit ID')
    selected = {}
    for name in WORKFLOWS:
        eligible = [row for row in rows if
                    row.get('head_sha') == revision and row.get('head_branch') == 'main'
                    and row.get('event') in ('push', 'workflow_dispatch')
                    and not (name == 'docker.yml' and row.get('event') == 'workflow_dispatch'
                             and row.get('display_title') == 'ARM64 transfer endurance')
                    and row.get('path') == '.github/workflows/' + name]
        latest = max(eligible, key=lambda row: row['id'], default=None)
        if not latest:
            raise ValueError(f'No main run for {name} at {revision}')
        if latest.get('status') != 'completed' or latest.get('conclusion') != 'success':
            raise ValueError(f"{name} run {latest['id']} has not passed at {revision}")
        selected[name] = latest['id']
    return selected


def checked(*args):
    return subprocess.check_output(args, text=True).strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('revision', help='Full commit ID on main')
    parser.add_argument('--repo', required=True, help='owner/repository')
    args = parser.parse_args()
    if not re.fullmatch(r'[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+', args.repo):
        parser.error('Invalid repository name')
    if not re.fullmatch('[a-f0-9]{40}', args.revision):
        parser.error('Expected a full commit ID')
    checked('git', 'merge-base', '--is-ancestor', args.revision, 'refs/remotes/origin/main')
    endpoint = f'repos/{args.repo}/actions/runs?branch=main&head_sha={args.revision}&per_page=100'
    pages = json.loads(checked('gh', 'api', '--paginate', '--slurp', endpoint))
    rows = [run for page in pages for run in page['workflow_runs']]
    if not pages or len(rows) != pages[0]['total_count']:
        raise ValueError('Incomplete workflow history')
    for name, run in evidence(rows, args.revision).items():
        print(f'{name} passed: https://github.com/{args.repo}/actions/runs/{run}')


if __name__ == '__main__':
    try:
        main()
    except (ValueError, subprocess.CalledProcessError) as error:
        sys.exit(f'Release evidence unavailable: {error}')
