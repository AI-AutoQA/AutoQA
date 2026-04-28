package com.autoqa.backend.infrastructure.aws;

import java.io.IOException;
import java.net.URI;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import software.amazon.awssdk.core.ResponseBytes;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.GetObjectResponse;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;

@Slf4j
@Component
@RequiredArgsConstructor
public class S3JsonClient {

    private final S3Client s3Client;
    private final ObjectMapper objectMapper;

    public JsonNode downloadJson(String s3Url) {
        S3Location loc = parse(s3Url);
        GetObjectRequest req = GetObjectRequest.builder()
                .bucket(loc.bucket())
                .key(loc.key())
                .build();
        try {
            ResponseBytes<GetObjectResponse> resp = s3Client.getObjectAsBytes(req);
            return objectMapper.readTree(resp.asByteArray());
        } catch (IOException e) {
            throw new RuntimeException("S3 JSON parse failed: " + s3Url, e);
        } catch (Exception e) {
            throw new RuntimeException("S3 download failed: " + s3Url, e);
        }
    }

    public <T> T downloadJson(String s3Url, Class<T> type) {
        S3Location loc = parse(s3Url);
        GetObjectRequest req = GetObjectRequest.builder()
                .bucket(loc.bucket())
                .key(loc.key())
                .build();
        try {
            ResponseBytes<GetObjectResponse> resp = s3Client.getObjectAsBytes(req);
            return objectMapper.readValue(resp.asByteArray(), type);
        } catch (IOException e) {
            throw new RuntimeException("S3 JSON parse failed: " + s3Url, e);
        } catch (Exception e) {
            throw new RuntimeException("S3 download failed: " + s3Url, e);
        }
    }

    public void uploadJson(String s3Url, Object payload) {
        S3Location loc = parse(s3Url);
        try {
            byte[] body = objectMapper.writeValueAsBytes(payload);
            PutObjectRequest req = PutObjectRequest.builder()
                    .bucket(loc.bucket())
                    .key(loc.key())
                    .contentType("application/json; charset=utf-8")
                    .build();
            s3Client.putObject(req, RequestBody.fromBytes(body));
            log.info("S3 PUT s3://{}/{} ({} bytes)", loc.bucket(), loc.key(), body.length);
        } catch (Exception e) {
            throw new RuntimeException("S3 upload failed: " + s3Url, e);
        }
    }

    private static S3Location parse(String s3Url) {
        if (s3Url == null || !s3Url.startsWith("s3://")) {
            throw new IllegalArgumentException("Not an s3:// URL: " + s3Url);
        }
        URI uri = URI.create(s3Url);
        String bucket = uri.getHost();
        String key = uri.getPath();
        if (key != null && key.startsWith("/")) {
            key = key.substring(1);
        }
        if (bucket == null || key == null || key.isBlank()) {
            throw new IllegalArgumentException("Invalid s3:// URL: " + s3Url);
        }
        return new S3Location(bucket, key);
    }

    private record S3Location(String bucket, String key) {}
}
