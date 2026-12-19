package dev.flowkernel;

import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.Authentication;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.web.bind.annotation.*;

import java.util.*;

@RestController
@RequestMapping("/api")
class AccessController {
    private final Schedules schedules;
    private final Accounts accounts;
    private final JdbcTemplate db;

    private final ProjectAccess projects;
    private final ProjectSecrets secrets;

    AccessController(
            Accounts accounts,
            JdbcTemplate db,
            ProjectAccess projects,
            ProjectSecrets secrets,
            Schedules schedules) {
        this.schedules = schedules;
        this.secrets = secrets;
        this.accounts = accounts;
        this.db = db;
        this.projects = projects;
    }

    @GetMapping("/admin/secrets")
    List<Map<String, Object>> secrets() {
        return secrets.list();
    }

    @PostMapping("/admin/secrets/{source}/{name}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void store(
            @PathVariable String source,
            @PathVariable String name,
            @RequestBody Map<String, String> body) {
        secrets.put(source, name, body.get("value"));
    }

    @PostMapping("/admin/secrets/{source}/{name}/remove")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void remove(@PathVariable String source, @PathVariable String name) {
        secrets.remove(source, name);
    }

    @GetMapping("/admin/projects")
    List<ProjectAccess.Grant> grants() {
        return projects.list();
    }

    @PostMapping("/admin/projects/{source}/{username}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void grant(
            @PathVariable String source,
            @PathVariable String username,
            @RequestBody Map<String, String> input,
            jakarta.servlet.http.HttpServletRequest request) {
        var grant = new ProjectAccess.Grant(username, source, input.get("role"));
        projects.change(grant);
        request.setAttribute("audit.target", grant.role());
    }

    @GetMapping("/session")
    Map<String, String> session(Authentication auth, CsrfToken csrf) {
        String role =
                auth == null
                        ? ""
                        : auth.getAuthorities().stream()
                                .map(a -> a.getAuthority())
                                .filter(a -> a.startsWith("ROLE_"))
                                .findFirst()
                                .orElseThrow()
                                .substring(5);
        return Map.of(
                "username",
                auth == null ? "" : auth.getName(),
                "role",
                role,
                "csrf",
                csrf.getToken(),
                "timezone",
                schedules.timezone(),
                "environment",
                System.getenv().getOrDefault("FLOWKERNEL_ENVIRONMENT", "LOCAL"));
    }

    @GetMapping("/admin/users")
    List<Map<String, Object>> users() {
        return accounts.list();
    }

    @PostMapping("/admin/users")
    @ResponseStatus(HttpStatus.CREATED)
    void create(
            @RequestBody Accounts.Account input, jakarta.servlet.http.HttpServletRequest request) {
        accounts.create(input);
        request.setAttribute("audit.target", input.username());
    }

    @PostMapping("/admin/users/{username}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void change(
            Authentication auth,
            @PathVariable String username,
            @RequestBody Accounts.Change input) {
        accounts.update(auth.getName(), username, input);
    }

    @GetMapping("/admin/audit")
    List<Map<String, Object>> audit(@RequestParam(defaultValue = "") String actor) {
        return db.queryForList(
                """
                SELECT * FROM audit_event WHERE (?='' OR actor=?) ORDER BY id DESC LIMIT 100
                """,
                actor,
                actor);
    }
}
