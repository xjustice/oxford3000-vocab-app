#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

REPO_NAME="${1:-oxford3000-vocab-app}"

if ! gh auth status >/dev/null 2>&1; then
  echo "GitHub CLI 로그인이 필요합니다. 먼저 아래 명령어를 실행해 로그인해 주세요:"
  echo "  gh auth login"
  exit 1
fi

GH_USER="$(gh api user -q .login)"
echo "GitHub 사용자: $GH_USER"

if gh repo view "$GH_USER/$REPO_NAME" >/dev/null 2>&1; then
  echo "기존 저장소 $GH_USER/$REPO_NAME 에 푸시합니다..."
  git remote remove origin 2>/dev/null || true
  git remote add origin "https://github.com/$GH_USER/$REPO_NAME.git"
  git push -u origin main
else
  echo "새 공개 저장소 $GH_USER/$REPO_NAME 생성 및 푸시 중..."
  gh repo create "$REPO_NAME" --public --source=. --remote=origin --push
fi

echo "GitHub Pages 활성화 중 (branch: main, path: /)..."
gh api --method POST "repos/$GH_USER/$REPO_NAME/pages" \
  -f "build_type=legacy" \
  -f "source[branch]=main" \
  -f "source[path]=/" >/dev/null 2>&1 || true

echo ""
echo "배포 요청 완료! 약 1~2분 후 아이폰 Safari에서 아래 주소로 접속하세요:"
echo "  https://$GH_USER.github.io/$REPO_NAME/"
echo ""
echo "아이폰 앱처럼 쓰기: Safari 하단 공유 버튼(□↑) -> '홈 화면에 추가'"
