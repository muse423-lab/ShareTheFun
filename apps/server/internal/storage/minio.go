package storage

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

func (s *Service) minioClient(cfg Config) (*minio.Client, string, error) {
	raw := strings.TrimSpace(cfg.Endpoint)
	if raw == "" {
		return nil, "", fmt.Errorf("%w: MinIO 缺少 Endpoint", ErrInvalidConfig)
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, "", fmt.Errorf("%w: MinIO Endpoint 需为 http/https 地址", ErrInvalidConfig)
	}
	if strings.Trim(u.Path, "/") != "" || u.RawQuery != "" {
		return nil, "", fmt.Errorf("%w: MinIO Endpoint 只需填写协议、主机和端口", ErrInvalidConfig)
	}
	bucket := strings.TrimSpace(cfg.Bucket)
	if bucket == "" {
		return nil, "", fmt.Errorf("%w: MinIO 缺少 Bucket", ErrInvalidConfig)
	}
	accessKey := strings.TrimSpace(cfg.Credentials.AccessKey)
	secretKey := strings.TrimSpace(cfg.Credentials.SecretKey)
	if accessKey == "" || secretKey == "" {
		return nil, "", fmt.Errorf("%w: MinIO 缺少 Access Key 或 Secret Key", ErrInvalidConfig)
	}
	client, err := minio.New(u.Host, &minio.Options{
		Creds:  credentials.NewStaticV4(accessKey, secretKey, ""),
		Secure: u.Scheme == "https",
		Region: strings.TrimSpace(cfg.Credentials.Region),
	})
	if err != nil {
		return nil, "", fmt.Errorf("%w: %v", ErrInvalidConfig, err)
	}
	return client, bucket, nil
}

func minioObjectKey(cfg Config, rel string) (string, error) {
	root, err := NormalizePath(cfg.RootPath)
	if err != nil {
		return "", err
	}
	rel, err = NormalizePath(rel)
	if err != nil {
		return "", err
	}
	return JoinPath(root, rel), nil
}

func mapMinioError(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	resp := minio.ToErrorResponse(err)
	switch resp.Code {
	case "NoSuchKey", "NoSuchBucket", "NoSuchObject":
		return ErrNotFound
	case "AccessDenied", "InvalidAccessKeyId", "SignatureDoesNotMatch", "AllAccessDisabled", "XMinioInvalidObjectName":
		return ErrPermission
	}
	switch resp.StatusCode {
	case http.StatusNotFound:
		return ErrNotFound
	case http.StatusUnauthorized, http.StatusForbidden:
		return ErrPermission
	}
	return fmt.Errorf("%w: %s", ErrUpstream, resp.Code)
}

func (s *Service) listMinIO(ctx context.Context, cfg Config, dir string) ([]Entry, error) {
	client, bucket, err := s.minioClient(cfg)
	if err != nil {
		return nil, err
	}
	key, err := minioObjectKey(cfg, dir)
	if err != nil {
		return nil, err
	}
	prefix := key
	if prefix != "" {
		prefix += "/"
	}
	entries := make([]Entry, 0)
	for obj := range client.ListObjects(ctx, bucket, minio.ListObjectsOptions{
		Prefix:    prefix,
		Recursive: false,
		MaxKeys:   1000,
	}) {
		if obj.Err != nil {
			return nil, mapMinioError(obj.Err)
		}
		if obj.Key == "" || obj.Key == prefix {
			continue
		}
		rel := strings.TrimPrefix(obj.Key, prefix)
		if strings.HasSuffix(rel, "/") {
			name := strings.TrimSuffix(rel, "/")
			if name == "" || strings.Contains(name, "/") {
				continue
			}
			entries = append(entries, Entry{
				Name:       name,
				Path:       ChildPath(dir, name),
				IsDir:      true,
				ModifiedAt: obj.LastModified,
			})
			continue
		}
		if strings.Contains(rel, "/") {
			continue
		}
		entries = append(entries, Entry{
			Name:       rel,
			Path:       ChildPath(dir, rel),
			IsDir:      false,
			Size:       obj.Size,
			ModifiedAt: obj.LastModified,
		})
	}
	return entries, nil
}

func (s *Service) presignMinIO(ctx context.Context, cfg Config, rel string) (string, error) {
	client, bucket, err := s.minioClient(cfg)
	if err != nil {
		return "", err
	}
	key, err := minioObjectKey(cfg, rel)
	if err != nil {
		return "", err
	}
	if key == "" {
		return "", fmt.Errorf("%w: 缺少对象路径", ErrInvalidConfig)
	}
	u, err := client.PresignedGetObject(ctx, bucket, key, 15*time.Minute, nil)
	if err != nil {
		return "", mapMinioError(err)
	}
	return u.String(), nil
}

func (s *Service) openMinIO(ctx context.Context, cfg Config, rel, rangeHeader string) (*Stream, error) {
	signed, err := s.presignMinIO(ctx, cfg, rel)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, signed, nil)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	req.Header.Set("User-Agent", "ShareTheFun/0.1")
	req.Header.Set("Accept", "*/*")
	if rangeHeader != "" {
		req.Header.Set("Range", rangeHeader)
	}
	res, err := s.do(ctx, req)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	if err := classifyHTTPStatus(res.StatusCode); err != nil || res.StatusCode >= 400 {
		if res.Body != nil {
			_ = res.Body.Close()
		}
		if err != nil {
			return nil, err
		}
		return nil, fmt.Errorf("%w: HTTP %d", ErrUpstream, res.StatusCode)
	}
	return streamFromResponse(res), nil
}
