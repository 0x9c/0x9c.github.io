# 0x9c.github.io

Astro로 만든 개인 블로그입니다. Pages CMS에서 GitHub로 로그인해 글, 사진, 상단 메뉴를 관리할 수 있습니다.

블로그 메뉴의 **로그인**에서 GitHub 계정으로 로그인하면 홈으로 돌아옵니다. 저장소 소유자와 관리자에게는 상단 방패 아이콘과 메뉴의 **관리자 페이지**가 표시됩니다. 이 버튼으로 Pages CMS의 **블로그 글** 목록을 엽니다. Pages CMS를 처음 열거나 해당 세션이 만료되면 CMS도 로그인을 요청합니다.

블로그 로그인은 30분간 유지되며 메뉴의 **블로그 로그아웃**으로 종료할 수 있습니다. 인증 Worker는 `auth/worker.mjs`이며 `auth/wrangler.jsonc`에 설정된 `blog-auth.rom.kr`에서 동작합니다. GitHub OAuth 앱의 콜백 주소는 `https://blog-auth.rom.kr/auth/callback`입니다. 앱의 Client Secret은 Worker의 `GITHUB_CLIENT_SECRET` Secret에 저장합니다. Worker 수정 후에는 `node --test auth/worker.test.mjs`로 확인하고 `npx wrangler@4 deploy --config auth/wrangler.jsonc`로 배포합니다. 블로그 빌드에서 `PUBLIC_BLOG_ADMIN_AUTH=true`로 이 연동을 켭니다.

## 처음 설정하기

1. GitHub 저장소의 **Settings → Pages → Build and deployment → Source**를 **GitHub Actions**로 설정합니다.
2. 이 저장소의 변경 사항을 GitHub `main` 브랜치에 올립니다.
3. 저장소의 **Actions** 탭에서 배포가 끝나면 GitHub Pages 설정에서 사이트를 확인합니다.
4. [Pages CMS](https://app.pagescms.org/)에 GitHub 계정으로 로그인하고, Pages CMS GitHub App이 이 저장소에 접근하도록 설치합니다. 설치할 때 이 저장소만 선택할 수 있습니다.
5. Pages CMS에서 `0x9c/0x9c.github.io`와 `main` 브랜치를 선택합니다.

Pages CMS는 별도 서비스이며, GitHub 저장소에 수정 사항을 저장합니다. 기본 설정에서는 저장 후 GitHub Actions가 사이트를 다시 빌드하고 배포합니다.

## 사용자 지정 도메인

이 프로젝트는 `https://blog.rom.kr`을 기준 주소로 사용합니다. GitHub 저장소의 **Settings → Pages → Custom domain**에 `blog.rom.kr`을 등록하고, Cloudflare의 `rom.kr` DNS에서 `blog` 레코드가 `0x9c.github.io`를 가리키도록 설정해야 합니다. 처음 연결할 때는 CNAME을 **DNS only**로 두고 GitHub의 DNS 검사와 인증서 발급을 확인합니다.

현재 `blog.rom.kr`에 연결된 기존 서비스가 있으므로 DNS 레코드를 바꾸면 해당 주소는 새 블로그를 가리키게 됩니다. GitHub Actions 방식에서는 `CNAME` 파일만으로 사용자 지정 도메인이 설정되지 않으며, GitHub Pages 설정도 필요합니다. DNS 및 인증서가 준비되면 Pages 설정에서 **Enforce HTTPS**를 켭니다.

## 글과 사진 올리기

### 비공개 초안에서 시작하기

1. 블로그에 GitHub 관리자로 로그인한 뒤 메뉴에서 **비공개 글쓰기**를 엽니다.
2. **새 글**에서 제목과 Markdown 본문을 작성합니다. **저장됨**이 표시되면 원고가 Cloudflare D1에 저장되어 같은 GitHub 계정으로 다시 열 수 있습니다. 다른 기기에서도 이어 쓸 수 있습니다.
3. 사진은 한 원고에 최대 8장, 장당 4 MiB까지 첨부할 수 있습니다. 본문에 삽입한 사진은 그 위치에, 나머지는 갤러리에 표시됩니다. **미리보기**에서 현재 배포된 테마의 상세 화면을 확인합니다. 미리보기는 외부 이미지를 설명으로 표시하고 본문의 HTML은 텍스트로 처리합니다.
4. 로그인 시간이 끝나면 편집 탭을 열어 둔 채 **새 탭에서 다시 로그인**을 누릅니다. 같은 계정으로 로그인한 후 원래 탭으로 돌아오면 마지막 저장 이후 입력도 이어 쓸 수 있습니다. 두 탭의 수정이 겹치면 내 원고를 내려받거나 저장된 버전을 다시 열 수 있습니다.
5. **발행**을 누르고 공개를 확인하면 선택한 글과 첨부 사진이 공개 저장소에 함께 기록됩니다. GitHub Pages 배포가 끝나면 **발행한 글 열기**로 확인합니다. 발행한 글은 Pages CMS에서 수정할 수 있습니다.

편집기는 `https://blog-auth.rom.kr/studio/`에서 실행됩니다. 새 환경을 구성할 때는 Worker 배포 전에 저장 공간과 발행 권한을 연결합니다.

```powershell
npx wrangler@4 d1 create zeti-blog-drafts --binding DRAFTS_DB --location apac --update-config --config auth/wrangler.jsonc
npx wrangler@4 d1 execute zeti-blog-drafts --remote --file auth/drafts.sql --config auth/wrangler.jsonc
npx wrangler@4 secret put DRAFT_PUBLISH_TOKEN --config auth/wrangler.jsonc
npx wrangler@4 deploy --config auth/wrangler.jsonc
```

기존 D1을 다시 연결할 때는 해당 데이터베이스의 ID를 사용합니다. 발행용 GitHub fine-grained token은 이 저장소 하나에 대해 **Contents → Read and write**를 부여하고 Worker Secret에 입력합니다. 키가 만료되면 같은 Secret을 교체합니다.

### Pages CMS에서 작성하기

1. Pages CMS에서 **블로그 글**을 선택한 다음 새 글을 만듭니다.
2. 제목, 글 소개, 작성일과 본문을 입력합니다. **글 주제**에서 Computer, Sound, Photo를 복수 선택할 수 있습니다. 선택한 주제마다 해당 목록에 글이 표시됩니다.
3. **대표 사진**에서 사진을 선택하거나 업로드합니다. 본문 편집기에서도 사진을 삽입할 수 있습니다. 동영상 글에는 **YouTube 동영상 주소**에 공유 링크를 넣습니다.
4. 저장하면 배포가 시작됩니다. **블로그에서 숨기기**를 켜면 글이 사이트 목록에서 제외됩니다. 이 방식은 원고와 파일을 공개 저장소에 기록합니다.

업로드된 사진은 저장소의 `public/uploads/`에 보관됩니다.

코드를 작성할 때는 본문 편집기에서 **Source**를 선택하고 아래처럼 언어 이름과 함께 백틱 세 개로 코드를 감쌉니다. 공개된 글에서는 문법 강조와 복사 버튼이 표시됩니다.

````markdown
```javascript
const greeting = '안녕하세요';
console.log(greeting);
```
````

## 상단 메뉴 바꾸기

Pages CMS의 **상단 메뉴**에서 메뉴 이름과 연결 주소를 수정하거나 항목을 추가·삭제·이동합니다. Home(`/`)은 안드로메다에서 글 본문과 미디어가 보이는 피드를 열고, 다른 테마에서는 전체 글 목록을 엽니다. Computer, Sound, Photo는 각각 `/tagged/computer/`, `/tagged/sound/`, `/tagged/photo/`를 엽니다. 소개 페이지는 `/about/`입니다. 외부 사이트는 `https://`로 시작하는 주소를 넣습니다.

새 일반 페이지를 만들려면 **소개 등 일반 페이지**에서 글을 작성하고 파일명을 지정합니다. 예를 들어 파일명을 `projects.md`로 만들었다면 메뉴 주소에 `/projects/`를 입력합니다. `blog`, `feed`, `login`, `tagged`, `themes`, `rss.xml` 등 이미 사용 중인 주소는 피하세요.

블로그 이름과 피드 소개 문구는 **블로그 기본 설정**에서 변경할 수 있습니다.

자기소개 글은 **소개 등 일반 페이지 → 소개 → 본문**에서 편집합니다. 문구를 선택하고 사슬 모양의 **Link** 버튼을 눌러 주소를 입력한 뒤 저장하세요. 안드로메다 프로필 카드는 자기소개의 첫 문단을 링크와 함께 보여 줍니다. 사진과 배너는 **블로그 기본 설정**에서 교체할 수 있습니다.

## 테마 바꾸기

1. [테마 미리보기](https://blog.rom.kr/themes/)에서 테마를 고르면 글 목록, 글 상세, 소개 페이지까지 같은 테마로 둘러볼 수 있습니다.
2. Pages CMS의 **블로그 기본 설정 → 블로그 테마**에서 원하는 테마를 선택하고 저장합니다.
3. 공개 블로그를 열거나 해당 탭으로 돌아오면 저장된 테마를 확인합니다. 열어 둔 탭도 화면이 보이는 동안 10초 간격으로 확인합니다. GitHub에 연결할 수 없거나 JavaScript가 꺼져 있으면 GitHub Pages가 배포한 버전을 표시합니다.

선택할 수 있는 테마에는 현재 사이트에 맞게 연결한 Astro 공식 블로그 스타터와 안드로메다 스타일이 포함됩니다. 다른 Astro 테마도 별도 통합 후 목록에 추가할 수 있습니다. 안드로메다의 프로필 이미지, 배너, 위치, 글 너비, 글꼴 및 프로필 정보는 블로그 기본 설정에서 수정합니다. 고딕을 선택하면 원본과 같은 Libre Franklin 글꼴을 사용하며, 한글은 기기에 설치된 한글 글꼴로 표시됩니다.

## 로컬에서 미리 보기

```powershell
npm install
npm run dev
```

터미널에 표시된 주소를 브라우저에서 엽니다. 배포 전에는 다음 명령으로 검사하고 빌드할 수 있습니다.

```powershell
npm run check
npm run build
```
