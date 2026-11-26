"""Install only missing jerry助手 connection skills, preserving edits and toggles."""
import shutil
import hashlib
from pathlib import Path

from core import settings

LEGACY_SKILL_HASHES = {
    "connect-qq-mail": {"15f260e59e83dbd8a94263d79a5c1d4ba0a804311e00cd5350a3ea65cc4f4a2f", "0b715d95ec9c5b922210560dc8bc00c889f67e06cdb2eab37843f5391440b1ec"},
    "connect-xiaohongshu": {"715d24c9bca748022c429aba92a7762d01ff490ecacacf3a44632eb594229071", "16ebe6d6b87e572a75c6acc280c7fac6f4372cfbd28061dbcf3364519b42c139", "60d2b3fa12b55c0df78e3d028d60ee18dc4274da83a9431344b5bdde2cd085d3"},
}
LEGACY_SCRIPT_HASHES = {
    "connect-qq-mail": {"079b7453e62f6aba238216d129a6efce85b9ef5a2212ba7ee5a0347c58c589ce"},
    "connect-xiaohongshu": {"ece6633840f4045ab2efb23a478831b31726101098e3b040e76b7d7141b8c563", "2eef71a3937cbafea312fa675d1f6c7ab86406d60e86e5c205db2c779fff25f1"},
}


def install_bundled_skills():
    root = Path(__file__).resolve().parent.parent / "bundled-skills"
    destination = settings.get_skills_dir()
    destination.mkdir(parents=True, exist_ok=True, mode=0o700)
    current = settings.get_settings()
    enabled = list(current.get("enabled_skills", []))
    changed = False
    for source in sorted(root.iterdir()):
        if not source.is_dir() or not (source / "SKILL.md").is_file():
            continue
        target = destination / source.name
        if target.exists() or target.is_symlink():
            # Migrate the doc + tool together only when BOTH are untouched known
            # bundle versions. Keep user edits, symlinks and disabled preferences.
            files = {"SKILL.md": LEGACY_SKILL_HASHES.get(source.name, set()),
                     "scripts/connect.py": LEGACY_SCRIPT_HASHES.get(source.name, set())}
            def migratable(relative, hashes):
                doc = target / relative
                shipped = source / relative
                return (not target.is_symlink() and not doc.parent.is_symlink()
                        and doc.is_file() and not doc.is_symlink() and shipped.is_file()
                        and hashlib.sha256(doc.read_bytes()).hexdigest() in
                        hashes | {hashlib.sha256(shipped.read_bytes()).hexdigest()})
            if source.name in LEGACY_SKILL_HASHES and all(migratable(p, h) for p, h in files.items()):
                for relative in files:
                    shutil.copyfile(source / relative, target / relative)
            continue
        shutil.copytree(source, target)
        if source.name not in enabled:
            enabled.append(source.name)
        changed = True
    if changed:
        current["enabled_skills"] = enabled
        settings.save_settings(current)
