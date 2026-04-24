package com.autoqa.backend.domain.auth.repository;

public interface RefreshTokenRepository {

    void save(String email, String identifier, String refreshToken);

    //    boolean exists(String email, String identifier, String refreshToken);

    void delete(String username, String identifier);

//    void deleteAll(String email);
}
