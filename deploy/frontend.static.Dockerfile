# ===== Frontend runtime image from a pre-built bundle =====
# Used by .github/workflows/deploy.yml: the React bundle is built on the
# GitHub runner (with node_modules + webpack caches), so this image only
# packages the result. Build context is a staging dir holding:
#   html/        the contents of frontend/build
#   nginx.conf   a copy of deploy/nginx.conf
# deploy/frontend.Dockerfile is still the self-contained build for manual use.
FROM nginx:1.25-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY html /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
