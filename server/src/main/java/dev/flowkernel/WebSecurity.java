package dev.flowkernel;

import jakarta.servlet.*;
import jakarta.servlet.http.*;

import org.springframework.context.annotation.*;
import org.springframework.http.HttpMethod;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.context.SecurityContextHolderFilter;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;

@Configuration
class WebSecurity {
    @Bean
    BCryptPasswordEncoder passwordEncoder() {
        return new BCryptPasswordEncoder(11);
    }

    @Bean
    SecurityFilterChain access(
            HttpSecurity http,
            Accounts accounts,
            JdbcTemplate db,
            @org.springframework.beans.factory.annotation.Value("${FLOWKERNEL_METRICS_TOKEN:}")
                    String metricsToken)
            throws Exception {
        return http.requestCache(cache -> cache.disable())
                .csrf(csrf -> csrf.ignoringRequestMatchers("/api/builds/github", "/api/github/*"))
                .authorizeHttpRequests(
                        rules ->
                                rules.dispatcherTypeMatchers(DispatcherType.ERROR)
                                        .permitAll()
                                        .requestMatchers(
                                                HttpMethod.GET,
                                                "/",
                                                "/index.html",
                                                "/assets/**",
                                                "/api/session")
                                        .permitAll()
                                        .requestMatchers(
                                                HttpMethod.POST,
                                                "/api/login",
                                                "/api/builds/github",
                                                "/api/github/*")
                                        .permitAll()
                                        .requestMatchers(HttpMethod.GET, "/actuator/prometheus")
                                        .access(
                                                (auth, context) -> {
                                                    String supplied =
                                                            context.getRequest()
                                                                    .getHeader("Authorization");
                                                    return new org.springframework.security
                                                            .authorization.AuthorizationDecision(
                                                            metricsToken.length() >= 32
                                                                    && supplied != null
                                                                    && java.security.MessageDigest
                                                                            .isEqual(
                                                                                    ("Bearer "
                                                                                                    + metricsToken)
                                                                                            .getBytes(
                                                                                                    java
                                                                                                            .nio
                                                                                                            .charset
                                                                                                            .StandardCharsets
                                                                                                            .UTF_8),
                                                                                    supplied
                                                                                            .getBytes(
                                                                                                    java
                                                                                                            .nio
                                                                                                            .charset
                                                                                                            .StandardCharsets
                                                                                                            .UTF_8)));
                                                })
                                        .requestMatchers("/api/admin/**")
                                        .hasRole("ADMIN")
                                        .requestMatchers(HttpMethod.GET, "/api/**")
                                        .authenticated()
                                        .requestMatchers(HttpMethod.POST, "/api/pipelines/validate")
                                        .authenticated()
                                        .requestMatchers(
                                                HttpMethod.POST,
                                                "/api/runs",
                                                "/api/runs/*/cancel",
                                                "/api/schedules",
                                                "/api/schedules/*/*",
                                                "/api/pipelines",
                                                "/api/builds",
                                                "/api/builds/preflight",
                                                "/api/deployments")
                                        .hasAnyRole("ADMIN", "OPERATOR")
                                        .anyRequest()
                                        .denyAll())
                .exceptionHandling(
                        errors ->
                                errors.authenticationEntryPoint(
                                                (req, res, ex) -> res.setStatus(401))
                                        .accessDeniedHandler((req, res, ex) -> res.setStatus(403)))
                .formLogin(
                        form ->
                                form.loginProcessingUrl("/api/login")
                                        .successHandler(
                                                (req, res, auth) -> {
                                                    req.setAttribute("audit.actor", auth.getName());
                                                    res.setStatus(204);
                                                })
                                        .failureHandler((req, res, ex) -> res.setStatus(401)))
                .logout(
                        logout ->
                                logout.logoutUrl("/api/logout")
                                        .logoutSuccessHandler(
                                                (req, res, auth) -> res.setStatus(204)))
                .addFilterAfter(new AccessAudit(accounts, db), SecurityContextHolderFilter.class)
                .build();
    }

    private static class AccessAudit extends OncePerRequestFilter {
        private final Accounts accounts;
        private final JdbcTemplate db;

        AccessAudit(Accounts accounts, JdbcTemplate db) {
            this.accounts = accounts;
            this.db = db;
        }

        @Override
        protected void doFilterInternal(
                HttpServletRequest req, HttpServletResponse res, FilterChain chain)
                throws IOException, ServletException {
            String path = req.getRequestURI();
            if (!path.startsWith("/api/")) {
                chain.doFilter(req, res);
                return;
            }
            var auth = SecurityContextHolder.getContext().getAuthentication();
            String actor = auth == null ? "anonymous" : auth.getName();
            if (auth != null && !accounts.valid(auth)) {
                SecurityContextHolder.clearContext();
                var session = req.getSession(false);
                if (session != null) session.invalidate();
                res.setStatus(401);
                return;
            }
            boolean write = "POST".equals(req.getMethod());
            boolean failed = true;
            try {
                chain.doFilter(req, res);
                failed = false;
            } finally {
                if (write || path.endsWith("/artifact") || res.getStatus() == 403) {
                    if (req.getAttribute("audit.actor") instanceof String login) actor = login;
                    if (path.equals("/api/builds/github") || path.startsWith("/api/github/"))
                        actor = res.getStatus() / 100 == 2 ? "github" : "anonymous";
                    db.update(
                            "INSERT INTO audit_event(actor,action,target,response_code) VALUES"
                                    + " (?,?,?,?)",
                            actor,
                            req.getMethod() + " " + path.substring(0, Math.min(path.length(), 180)),
                            req.getAttribute("audit.target"),
                            failed ? 500 : res.getStatus());
                }
            }
        }
    }
}
