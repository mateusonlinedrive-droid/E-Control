FROM python:3.12-slim
WORKDIR /service
COPY collaboration_server/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt
COPY collaboration_server ./collaboration_server
RUN useradd --create-home infonext
USER infonext
ENV PORT=8080
CMD ["sh", "-c", "uvicorn collaboration_server.service:create_app --factory --host 0.0.0.0 --port ${PORT}"]
