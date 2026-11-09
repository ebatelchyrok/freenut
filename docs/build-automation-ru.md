# Сборка и CI FreeNut / Walnut

Актуальная инструкция — `docs/enterprise-update-ru.md` и `engines/walnut/ci/README.md`. Windows — автоматическая сборка по умолчанию; Linux и macOS добавляются вручную через `platforms=all`. Сборка Walnut на GitHub-hosted Windows экспериментальна и требует проверки хранения и бюджета. Опциональные старые workflows перенесены в `.github/optional-workflows/` и не запускаются автоматически.

## Сбой сборки

Исходники теперь сохраняются по умолчанию в интерфейсе. В Windows по возможности выбирается современный MSVC с ATL, очищается унаследованная VS-среда только дочернего процесса, сохраняются резервные копии меняемых файлов; при ошибках GN отключаются только однозначные неиспользуемые простые аргументы. Если формат upstream изменился или повреждены исходники, сборка останавливается без удаления дерева. Резервные копии — `*.walnut-backup-*`. Не вмешивайтесь в каталог работающей сборки. Новые исправления не воздействуют на уже запущенную сборку: используйте после её завершения и сохраните build.log.

Источники: https://docs.github.com/en/actions/reference/runners/github-hosted-runners ; https://docs.github.com/en/actions/reference/limits ; https://chromium.googlesource.com/chromium/src/+/main/docs/windows_build_instructions.md
