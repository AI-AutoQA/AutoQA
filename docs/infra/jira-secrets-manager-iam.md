# Jira Secrets Manager IAM 권한 요청

백엔드의 사용자별 Jira token 저장 기능을 위해 `autoqa/prod/user-jira/*` prefix 에 대한 Secrets Manager 권한이 필요합니다.

- 액션: `CreateSecret` / `PutSecretValue` / `GetSecretValue` / `DeleteSecret`
- 시크릿 이름 패턴: `autoqa/prod/user-jira/{userId}`
- 백엔드 코드는 기존 `CredentialVaultService` (`autoqa/prod/qa-creds/*`) 와 같은 패턴으로 동작

기존 IAM 정책 상태에 따라:
- qa-creds prefix 로 좁혀진 권한이라면 → Resource 에 user-jira prefix 한 줄 추가
- 더 넓은 권한이면 → user-jira prefix 가 그 안에 들어가는지 확인만

```json
"Resource": "arn:aws:secretsmanager:ap-northeast-2:{ACCOUNT_ID}:secret:autoqa/prod/user-jira/*"
```
