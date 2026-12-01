$ErrorActionPreference = 'Stop'
$stored = Get-Content -LiteralPath (Join-Path $env:LOCALAPPDATA 'everycoll-worker-password.dpapi')
$password = (New-Object Net.NetworkCredential('', (ConvertTo-SecureString $stored))).Password
$certificate = [IO.File]::ReadAllBytes((Join-Path $env:LOCALAPPDATA 'everycoll-supabase-ca.crt'))
$address = 'postgresql://everycoll_worker.woajelcxewisysfugeie:{0}@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres?sslmode=verify-full&sslrootcert=/etc/everycoll/supabase-ca.pem' -f [Uri]::EscapeDataString($password)
$script = @'
import base64
import grp
import os
import re
import subprocess
import tempfile
from pathlib import Path

settings = Path('/etc/everycoll/collector.env')
group = grp.getgrnam('everycoll').gr_gid
def stage(data):
    with tempfile.NamedTemporaryFile(dir=settings.parent, delete=False) as f:
        os.fchown(f.fileno(), 0, group)
        os.fchmod(f.fileno(), 0o640)
        f.write(data)
        return Path(f.name)

certificate = base64.b64decode('CERTIFICATE_DATA')
os.replace(stage(certificate), settings.parent / 'supabase-ca.pem')
line = 'EVERYCOLL_DATABASE_URL=CONNECTION_URL'
content = settings.read_text()
content, count = re.subn(r'^EVERYCOLL_DATABASE_URL=.*$', lambda _: line, content, flags=re.M)
if not count:
    content += '\n' + line + '\n'
pending = stage(content.encode())
try:
    check = """import { connectDatabase, checkDatabase } from './worker/database.mjs';
const db = connectDatabase(process.env);
try { await db.connect(); await checkDatabase(db); }
catch (e) { console.error('DB check failed:', e.code || e.name); process.exitCode = 1; }
finally { await db.end(); }"""
    subprocess.run(['runuser', '-u', 'everycoll', '--', '/opt/everycoll-node/bin/node',
                    '--env-file=' + str(pending), '--input-type=module', '-e', check],
                   cwd='/opt/everycoll/current', check=True)
    os.replace(pending, settings)
    print('Database connected')
finally:
    pending.unlink(missing_ok=True)
'@
$script.Replace('CERTIFICATE_DATA', [Convert]::ToBase64String($certificate)).Replace('CONNECTION_URL', $address) |
    ssh.exe -T -o StrictHostKeyChecking=yes root@187.53.133.67 python3 -
exit $LASTEXITCODE
