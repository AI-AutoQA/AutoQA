package com.autoqa.backend.domain.auth.security;

import com.autoqa.backend.domain.user.entity.User;
import com.autoqa.backend.domain.user.enums.UserStatus;
import com.autoqa.backend.domain.user.repository.UserJpaRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.core.userdetails.UsernameNotFoundException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Slf4j
@Service
@Transactional
@RequiredArgsConstructor
public class CustomUserDetailsService implements UserDetailsService {

    private final UserJpaRepository userJpaRepository;

    @Override
    public UserDetails loadUserByUsername(String username) throws UsernameNotFoundException {

        User user = userJpaRepository.findByUsername(username)
            .filter(u -> u.getStatus() == UserStatus.ACTIVE)
            .orElseThrow(() -> {
                log.error("Not found user");
                return new UsernameNotFoundException("Not found user");
            });

        return CustomUserDetails.forLogin(user);
    }
}
