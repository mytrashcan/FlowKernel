package dev.flowkernel;

import java.nio.charset.StandardCharsets;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.userdetails.*;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

@Service
class Accounts implements UserDetailsService, ApplicationRunner {
    record Account(String username,String password,String role) {}
    record Change(String role,boolean enabled) {}
    private final JdbcTemplate db;
    private final BCryptPasswordEncoder encoder;
    private final boolean bootstrap;

    Accounts(JdbcTemplate db,BCryptPasswordEncoder encoder,@Value("${flowkernel.dispatch:true}") boolean bootstrap) {
        this.db=db;
        this.encoder=encoder;
        this.bootstrap=bootstrap;
    }

    @Override public void run(ApplicationArguments args) {
        if (!bootstrap || !db.queryForList("SELECT username FROM operator_account WHERE username='admin'").isEmpty()) return;
        String password=System.getenv("FLOWKERNEL_ADMIN_PASSWORD");
        if (password==null || password.length()<16) throw new IllegalStateException("Set FLOWKERNEL_ADMIN_PASSWORD for first startup");
        create(new Account("admin",password,"ADMIN"));
    }

    @Override public UserDetails loadUserByUsername(String username) {
        return db.query("SELECT * FROM operator_account WHERE username=?",(rs,i)->
            User.withUsername(rs.getString("username")).password(rs.getString("password_hash"))
                .authorities("ROLE_"+rs.getString("role"),"GEN_"+rs.getLong("generation"))
                .disabled(!rs.getBoolean("enabled")).build(), username)
            .stream().findFirst().orElseThrow(()->new UsernameNotFoundException("Unknown account"));
    }

    boolean valid(org.springframework.security.core.Authentication auth) {
        var generation=db.queryForList("SELECT generation FROM operator_account WHERE username=? AND enabled",
            Long.class,auth.getName());
        return !generation.isEmpty() && auth.getAuthorities().stream()
            .anyMatch(a->a.getAuthority().equals("GEN_"+generation.getFirst()));
    }

    List<Map<String,Object>> list() {
        return db.queryForList("SELECT username,role,enabled,created_at FROM operator_account ORDER BY username");
    }

    private void validateRole(String role) {
        if (role==null || !Set.of("ADMIN","OPERATOR","VIEWER").contains(role))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
    }

    void create(Account input) {
        validateRole(input.role());
        if ("anonymous".equals(input.username()) || "github".equals(input.username()))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        if (input.username()==null || !input.username().matches("[a-z][a-z0-9_-]{2,31}")
                || input.password()==null || input.password().isBlank() || input.password().length()<12
                || input.password().getBytes(StandardCharsets.UTF_8).length>72)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        if (db.update("""
            INSERT INTO operator_account(username,password_hash,role) VALUES (?,?,?) ON CONFLICT DO NOTHING
            """,input.username(),encoder.encode(input.password()),input.role())==0)
            throw new ResponseStatusException(HttpStatus.CONFLICT);
    }

    void update(String actor,String username,Change change) {
        if (username.equals(actor) || username.equals("admin")) throw new ResponseStatusException(HttpStatus.CONFLICT);
        validateRole(change.role());
        if (db.update("""
            UPDATE operator_account SET role=?,enabled=?,generation=generation+1 WHERE username=?
            """,change.role(),change.enabled(),username)==0)
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
    }
}
