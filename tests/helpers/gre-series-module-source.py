"""Isolate the approved series module on HEAD; never include other dirty files."""
import hashlib
import io
import json
import subprocess
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parents[2]
out = root / 'output/gre-series-administration-lifecycle-20261127/module'
files = [
 'packages/contracts/src/gre-series-administration.ts', 'packages/contracts/src/index.ts',
 'services/billing-service/src/gre-series-administration.ts',
 'services/billing-service/src/gre-series-administration.controller.ts',
 'services/billing-service/src/gre-series-usage.ts',
 'services/billing-service/src/application/station-admin.service.ts',
 'services/billing-service/src/app.module.ts', 'services/billing-service/src/production-guides.module.ts',
 'services/billing-service/prisma/updates/20261127_gre_series_administration_v1.sql',
 'scripts/update-igv-catalogs-gre.cjs', 'scripts/export-production-schemas.cjs',
 'apps/web-pwa/features/workspace/gre-series-admin.tsx',
 'apps/web-pwa/features/workspace/gre-series-administration.tsx',
 'apps/web-pwa/features/workspace/station-admin.tsx',
 'tests/gre-series-environment.e2e.cjs', 'tests/gre-series-administration-schema.e2e.cjs', 'tests/gre-series-administration.spec.ts', 'tests/gre-series-administration.e2e.cjs',
 'tests/helpers/gre-series-environment-scenarios.cjs', 'tests/helpers/gre-series-module-scenarios.cjs', 'tests/helpers/gre-series-lifecycle-ui.cjs', 'tests/helpers/gre-series-module-source.py',
]

def main():
    head = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=root).decode().strip()
    assert head == '3b3971e82bea29e5968e4ce6a2127e707e6da75e', 'Review base before exporting'
    raw = subprocess.check_output(['git', 'archive', '--format=zip', head], cwd=root)
    context = out / 'linux-source'
    context.mkdir(parents=True, exist_ok=True)
    # Extract only tracked HEAD plus explicitly approved module files.
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        for entry in z.infolist():
            target = context / entry.filename
            assert target.resolve().is_relative_to(context.resolve())
            if entry.is_dir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(z.read(entry))
    entries = []
    for file in files:
        raw = (root / file).read_bytes()
        target = context / file
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(raw)
        entries.append({'path': file, 'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest()})
    assert not (context / 'api-contracts/PLAN_GESTION_CORRECCIONES_GRE_V1.md').exists()
    diagnostic = subprocess.check_output(['git', 'show', f'{head}:scripts/diagnose-gre-series.ps1'], cwd=root)
    assert (context / 'scripts/diagnose-gre-series.ps1').read_bytes() == diagnostic
    (out / 'source-manifest.json').write_text(json.dumps({'head': head, 'files': entries,
      'context': 'tracked HEAD plus explicit module files; no local diagnostics/plan/Compra manifest',
      'excludes': ['all pre-existing output, private fixtures and credentials', 'Diagnostico4 local changes',
                   'api-contracts/PLAN_GESTION_CORRECCIONES_GRE_V1.md']}, indent=2), encoding='utf-8')
    print(json.dumps({'files': len(entries), 'base': head, 'context': str(context)}))

if __name__ == '__main__':
    main()
