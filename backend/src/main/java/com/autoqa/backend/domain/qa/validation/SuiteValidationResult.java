package com.autoqa.backend.domain.qa.validation;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

import lombok.Getter;

/**
 * Suite 유효성 검증 결과.
 * <p>
 * error → 실행 불가 (Worker 로 전달되면 반드시 실패) → 재시도 또는 FAILED 처리
 * warning → 실행은 되지만 의도와 다를 수 있음 → 검증 통과, 응답에 포함
 */
@Getter
public class SuiteValidationResult {

    private final List<String> errors = new ArrayList<>();
    private final List<String> warnings = new ArrayList<>();

    public boolean isValid() {
        return errors.isEmpty();
    }

    public void addError(String message) {
        errors.add(message);
    }

    public void addWarning(String message) {
        warnings.add(message);
    }

    public List<String> getErrors() {
        return Collections.unmodifiableList(errors);
    }

    public List<String> getWarnings() {
        return Collections.unmodifiableList(warnings);
    }
}
