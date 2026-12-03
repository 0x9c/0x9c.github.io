export const blogAdminAuth = import.meta.env.PUBLIC_BLOG_ADMIN_AUTH === 'true';
export const authOrigin = 'https://blog-auth.rom.kr';
export const editorUrl = 'https://app.pagescms.org/github/0x9c/0x9c.github.io/main/collection/posts';

export function postEditorUrl(filePath: string) {
  return editorUrl + '/entry/' + filePath.replaceAll('\\', '/').split('/').map(encodeURIComponent).join('/');
}
