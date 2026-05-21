package com.autoqa.backend.infrastructure.aws;

import java.net.URI;
import java.time.Duration;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;
import software.amazon.awssdk.services.s3.presigner.model.GetObjectPresignRequest;
import software.amazon.awssdk.services.s3.presigner.model.PresignedGetObjectRequest;

/**
 * raw {@code s3://bucket/key} URL → https presigned URL 변환.
 * 브라우저가 s3:// 스킴을 못 읽기 때문에 응답에 s3:// 가 그대로 내려가면 영상/이미지가 깨진다.
 * <p>
 * Worker 측에서는 분석 스크린샷에 대해서만 직접 presigned URL 을 만들어 emit 하고
 * (playwright/src/infra/s3Artifacts.js#getSignedUrl), 실행 영상은 raw s3:// 만 보낸다.
 * 백엔드가 응답/WS publish 시점에 변환해야 한다.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class S3UrlPresigner {

    private static final Duration DEFAULT_EXPIRES_IN = Duration.ofHours(1);

    private final S3Presigner s3Presigner;

    /**
     * raw s3:// URL 을 presigned https URL 로 변환.
     * 입력이 null/blank 면 null, 이미 http(s) 면 그대로 반환 (이미 presigned 처리된 케이스).
     */
    public String presignOrPassthrough(String url) {
        if (url == null || url.isBlank()) return null;
        if (url.startsWith("http://") || url.startsWith("https://")) return url;
        if (!url.startsWith("s3://")) return url;

        try {
            URI uri = URI.create(url);
            String bucket = uri.getHost();
            String key = uri.getPath();
            if (key != null && key.startsWith("/")) {
                key = key.substring(1);
            }
            if (bucket == null || key == null || key.isBlank()) {
                log.warn("Invalid s3:// URL, returning as-is: {}", url);
                return url;
            }
            GetObjectPresignRequest req = GetObjectPresignRequest.builder()
                    .signatureDuration(DEFAULT_EXPIRES_IN)
                    .getObjectRequest(GetObjectRequest.builder().bucket(bucket).key(key).build())
                    .build();
            PresignedGetObjectRequest presigned = s3Presigner.presignGetObject(req);
            return presigned.url().toString();
        } catch (Exception e) {
            log.warn("presign failed for {}: {}", url, e.getMessage());
            return url;
        }
    }
}
