from pathlib import Path
import re
import runpy
import unittest

gate = runpy.run_path(str(Path(__file__).with_name('release-evidence.py')))
revision = 'a' * 40


class EvidenceTest(unittest.TestCase):
    def setUp(self):
        self.runs = [
            dict(id=index, path='.github/workflows/' + name, head_sha=revision,
                 head_branch='main', event='push', status='completed', conclusion='success')
            for index, name in enumerate(gate['WORKFLOWS'], start=1)
        ]

    def test_requires_each_check_on_main_and_exact_commit(self):
        for i in range(len(self.runs)):
            with self.assertRaises(ValueError):
                gate['evidence'](self.runs[:i] + self.runs[i+1:], revision)
        for change in [dict(head_branch='dev'), dict(head_sha='b'*40), dict(event='pull_request'),
                       dict(path='.github/workflows/other.yml'), dict(status='in_progress'),
                       dict(conclusion='cancelled'), dict(conclusion='skipped')]:
            with self.assertRaises(ValueError):
                gate['evidence']([dict(self.runs[0], **change), *self.runs[1:]], revision)

    def test_supplementary_arm_run_does_not_replace_docker_evidence(self):
        workflow = Path(__file__).resolve().parents[1] / '.github/workflows/docker.yml'
        title = re.search(r"inputs\.arm64_endurance && '([^']+)'", workflow.read_text())
        self.assertIsNotNone(title)
        self.assertEqual(title[1], 'ARM64 transfer endurance')
        docker = next(row for row in self.runs if row['path'].endswith('/docker.yml'))
        other = [row for row in self.runs if row is not docker]
        special = dict(docker, id=12, event='workflow_dispatch', display_title=title[1])
        with self.assertRaisesRegex(ValueError, 'docker.yml'):
            gate['evidence']([*other, special], revision)
        for normal in (dict(docker, event='workflow_dispatch', display_title='Docker builds'),
                       dict(docker, event='push', display_title=title[1])):
            result = gate['evidence']([*other, normal, special], revision)
            self.assertEqual(result['docker.yml'], docker['id'])

    def test_new_failure_overrides_old_pass_until_manual_recheck(self):
        failed = dict(self.runs[0], id=30, conclusion='failure')
        with self.assertRaises(ValueError):
            gate['evidence']([failed, *self.runs], revision)
        manual = dict(self.runs[0], id=31, event='workflow_dispatch')
        result = gate['evidence']([manual, *self.runs, failed], revision)
        self.assertEqual(result['quality.yml'], 31)


if __name__ == '__main__':
    unittest.main()
