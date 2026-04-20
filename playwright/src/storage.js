'use strict';

/**
 * 분석 결과 저장 플레이스홀더.
 * 실제 구현 시 MinIO 또는 S3에 스크린샷 / HTML 리포트를 업로드한다.
 *
 * 현재는 로컬 경로를 반환하지 않고 null을 반환한다.
 * 백엔드는 reportPath가 null이어도 정상 처리한다.
 */
async function saveReport({ jobId, title, currentUrl, visited, durationMs }) {
  console.log(`[Storage] Job ${jobId} 결과 저장 (플레이스홀더) - title="${title}" url=${currentUrl}`);
  // TODO: 스크린샷 캡처 후 MinIO 업로드
  return null;
}

module.exports = { saveReport };
