package com.autoqa.backend.domain.project;

import com.autoqa.backend.domain.project.dto.ProjectCreateRequest;
import com.autoqa.backend.domain.project.dto.ProjectResponse;
import jakarta.persistence.EntityNotFoundException;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;

@Service
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class ProjectService {

    private final ProjectRepository projectRepository;

    public List<ProjectResponse> getAll() {
        return projectRepository.findAll().stream()
                .map(ProjectResponse::from)
                .toList();
    }

    public ProjectResponse getById(Long id) {
        Project project = projectRepository.findById(id)
                .orElseThrow(() -> new EntityNotFoundException("Project not found: " + id));
        return ProjectResponse.from(project);
    }

    @Transactional
    public ProjectResponse create(ProjectCreateRequest request) {
        Project project = Project.builder()
                .name(request.getName())
                .baseUrl(request.getBaseUrl())
                .description(request.getDescription())
                .build();
        return ProjectResponse.from(projectRepository.save(project));
    }

    @Transactional
    public void delete(Long id) {
        if (!projectRepository.existsById(id)) {
            throw new EntityNotFoundException("Project not found: " + id);
        }
        projectRepository.deleteById(id);
    }
}
