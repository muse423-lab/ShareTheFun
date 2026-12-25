package hongguo

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
)

// BridgeSMSCodeResult is the bounded result of requesting an SMS login code.
type BridgeSMSCodeResult struct {
	OK        bool   `json:"ok"`
	Error     string `json:"error"`
	ErrorCode string `json:"errorCode"`
	RetryTime int    `json:"retryTime"`
	HasTicket bool   `json:"hasTicket"`
}

// BridgeSMSLoginResult is the bounded result of a mobile SMS login. Cookie and
// Token are only passed back to the server for encrypted binding storage and
// are never logged.
type BridgeSMSLoginResult struct {
	OK          bool     `json:"ok"`
	Error       string   `json:"error"`
	ErrorCode   string   `json:"errorCode"`
	MFARequired bool     `json:"mfaRequired"`
	UID         string   `json:"uid"`
	UserName    string   `json:"userName"`
	Cookie      string   `json:"cookie"`
	Token       string   `json:"token"`
	DiagHeaders []string `json:"diagHeaders"`
	DiagKeys    []string `json:"diagKeys"`
	TokenPath   string   `json:"tokenPath"`
}

// SMSBridge is implemented by app bridges that support mobile SMS login.
type SMSBridge interface {
	SendSMSCode(ctx context.Context, mobile string) (*BridgeSMSCodeResult, error)
	SMSLogin(ctx context.Context, mobile, code string) (*BridgeSMSLoginResult, error)
}

// SMSProvider is an optional provider capability for Hongguo SMS login.
type SMSProvider interface {
	SendHongguoSMSCode(ctx context.Context, mobile string) (*BridgeSMSCodeResult, error)
	HongguoSMSLogin(ctx context.Context, mobile, code string) (*BridgeSMSLoginResult, error)
}

func (b *BridgeClient) postBridgeJSON(ctx context.Context, endpointPath string, payload, out any) error {
	b.mu.Lock()
	defer b.mu.Unlock()

	if b.externalURL != "" {
		return b.postBridgeURL(ctx, b.externalURL, b.externalToken, endpointPath, payload, out)
	}
	var lastErr error
	for attempt := 0; attempt < 2; attempt++ {
		if err := b.ensureProcessLocked(ctx); err != nil {
			return err
		}
		proc := b.proc
		err := b.postBridgeURL(ctx, proc.baseURL, proc.token, endpointPath, payload, out)
		if err == nil {
			return nil
		}
		lastErr = err
		select {
		case <-proc.exited:
			b.stopProcessLocked(proc)
			continue
		default:
		}
		if isLikelyConnectionError(err) {
			b.stopProcessLocked(proc)
			continue
		}
		return err
	}
	return lastErr
}

func (b *BridgeClient) postBridgeURL(ctx context.Context, baseURL, bridgeAuthToken, endpointPath string, payload, out any) error {
	reqCtx, cancel := context.WithTimeout(ctx, bridgeRequestTimeout)
	defer cancel()
	body, err := json.Marshal(payload)
	if err != nil {
		return errors.New("hongguo app bridge request failed")
	}
	endpoint := strings.TrimRight(baseURL, "/") + endpointPath
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return errors.New("hongguo app bridge request failed")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if bridgeAuthToken != "" {
		req.Header.Set("Authorization", "Bearer "+bridgeAuthToken)
	}
	res, err := b.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("hongguo app bridge request failed: %v", err)
	}
	defer res.Body.Close()
	respBody, err := io.ReadAll(io.LimitReader(res.Body, bridgeMaxBodyBytes+1))
	if err != nil || len(respBody) > bridgeMaxBodyBytes {
		return errors.New("hongguo app bridge response invalid")
	}
	if res.StatusCode != http.StatusOK {
		var envelope struct {
			Error struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		_ = json.Unmarshal(respBody, &envelope)
		if strings.TrimSpace(envelope.Error.Message) != "" {
			return fmt.Errorf("hongguo app bridge %s returned HTTP %d: %s", endpointPath, res.StatusCode, strings.TrimSpace(envelope.Error.Message))
		}
		return fmt.Errorf("hongguo app bridge %s returned HTTP %d", endpointPath, res.StatusCode)
	}
	if err := json.Unmarshal(respBody, out); err != nil {
		return errors.New("hongguo app bridge response malformed")
	}
	return nil
}

// SendSMSCode requests a Hongguo mobile login verification code through the
// bridge (official App passport protocol).
func (b *BridgeClient) SendSMSCode(ctx context.Context, mobile string) (*BridgeSMSCodeResult, error) {
	mobile = strings.TrimSpace(mobile)
	if !validMainlandMobile(mobile) {
		return nil, fmt.Errorf("%w: 手机号格式不正确", ErrInvalidInput)
	}
	var out BridgeSMSCodeResult
	if err := b.postBridgeJSON(ctx, "/account/send-code", map[string]string{"mobile": mobile}, &out); err != nil {
		return nil, fmt.Errorf("%w: %s", ErrUpstream, err.Error())
	}
	return &out, nil
}

// SMSLogin completes a Hongguo mobile SMS login through the bridge.
func (b *BridgeClient) SMSLogin(ctx context.Context, mobile, code string) (*BridgeSMSLoginResult, error) {
	mobile = strings.TrimSpace(mobile)
	code = strings.TrimSpace(code)
	if !validMainlandMobile(mobile) || !validSMSCode(code) {
		return nil, fmt.Errorf("%w: 手机号或验证码格式不正确", ErrInvalidInput)
	}
	var out BridgeSMSLoginResult
	if err := b.postBridgeJSON(ctx, "/account/login", map[string]string{"mobile": mobile, "code": code}, &out); err != nil {
		return nil, fmt.Errorf("%w: %s", ErrUpstream, err.Error())
	}
	if len(out.Cookie) > 16384 || len(out.Token) > 8192 {
		return nil, fmt.Errorf("%w: 登录会话数据过大", ErrUpstream)
	}
	return &out, nil
}

func validMainlandMobile(s string) bool {
	if len(s) != 11 || s[0] != '1' || s[1] < '3' || s[1] > '9' {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func validSMSCode(s string) bool {
	if len(s) < 4 || len(s) > 8 {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func (p *WebProvider) smsBridge() (SMSBridge, error) {
	if p == nil || p.bridge == nil {
		return nil, fmt.Errorf("%w: 红果 App bridge 未启用", ErrDisabled)
	}
	sb, ok := p.bridge.(SMSBridge)
	if !ok {
		return nil, fmt.Errorf("%w: 红果 App bridge 不支持短信登录", ErrDisabled)
	}
	return sb, nil
}

// SendHongguoSMSCode implements SMSProvider for the real website/App provider.
func (p *WebProvider) SendHongguoSMSCode(ctx context.Context, mobile string) (*BridgeSMSCodeResult, error) {
	sb, err := p.smsBridge()
	if err != nil {
		return nil, err
	}
	return sb.SendSMSCode(ctx, mobile)
}

// HongguoSMSLogin implements SMSProvider for the real website/App provider.
func (p *WebProvider) HongguoSMSLogin(ctx context.Context, mobile, code string) (*BridgeSMSLoginResult, error) {
	sb, err := p.smsBridge()
	if err != nil {
		return nil, err
	}
	return sb.SMSLogin(ctx, mobile, code)
}
