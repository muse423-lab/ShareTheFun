package netease

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"strings"
)

const (
	weapiPresetKey = "0CoJUm6Qyw8W8jud"
	weapiIV        = "0102030405060708"
	weapiBase62    = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
	weapiModulus   = "00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7"
	weapiExponent  = "010001"
	weapiRSAPad    = 256
)

func weapiAES(text, key string) (string, error) {
	block, err := aes.NewCipher([]byte(key))
	if err != nil {
		return "", err
	}
	padded := pkcs7Pad([]byte(text), aes.BlockSize)
	out := make([]byte, len(padded))
	cipher.NewCBCEncrypter(block, []byte(weapiIV)).CryptBlocks(out, padded)
	return base64.StdEncoding.EncodeToString(out), nil
}

func pkcs7Pad(data []byte, blockSize int) []byte {
	pad := blockSize - len(data)%blockSize
	out := make([]byte, len(data)+pad)
	copy(out, data)
	for i := len(data); i < len(out); i++ {
		out[i] = byte(pad)
	}
	return out
}

func weapiRSA(secret string) (string, error) {
	reversed := make([]byte, len(secret))
	for i := range secret {
		reversed[i] = secret[len(secret)-1-i]
	}
	mod, ok := new(big.Int).SetString(weapiModulus, 16)
	if !ok {
		return "", fmt.Errorf("invalid weapi modulus")
	}
	exp, ok := new(big.Int).SetString(weapiExponent, 16)
	if !ok {
		return "", fmt.Errorf("invalid weapi exponent")
	}
	text := new(big.Int).SetBytes(reversed)
	enc := new(big.Int).Exp(text, exp, mod)
	return fmt.Sprintf("%0*x", weapiRSAPad, enc), nil
}

// weapiParams encrypts a payload the way the NetEase web client does.
func weapiParams(payload any) (string, string, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return "", "", err
	}
	secretBytes := make([]byte, 16)
	if _, err := rand.Read(secretBytes); err != nil {
		return "", "", err
	}
	secret := make([]byte, 16)
	for i, b := range secretBytes {
		secret[i] = weapiBase62[int(b)%len(weapiBase62)]
	}
	first, err := weapiAES(string(raw), weapiPresetKey)
	if err != nil {
		return "", "", err
	}
	params, err := weapiAES(first, string(secret))
	if err != nil {
		return "", "", err
	}
	encSecKey, err := weapiRSA(string(secret))
	if err != nil {
		return "", "", err
	}
	return params, encSecKey, nil
}

// weapiPost sends an encrypted POST /weapi request and returns the raw body
// and response cookies.
func (c *Client) weapiPost(ctx context.Context, path string, payload any, cookie string) ([]byte, []*http.Cookie, int, error) {
	return c.weapiPostWithHeaders(ctx, path, payload, cookie, nil)
}

func (c *Client) weapiPostWithHeaders(ctx context.Context, path string, payload any, cookie string, headers map[string]string) ([]byte, []*http.Cookie, int, error) {
	params, encSecKey, err := weapiParams(payload)
	if err != nil {
		return nil, nil, 0, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	form := url.Values{}
	form.Set("params", params)
	form.Set("encSecKey", encSecKey)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.apiBase+path, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, nil, 0, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Referer", referer)
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	if cookie != "" {
		req.Header.Set("Cookie", cookie)
	}
	for k, v := range headers {
		if v != "" {
			req.Header.Set(k, v)
		}
	}
	res, err := c.http.Do(req)
	if err != nil {
		return nil, nil, 0, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return nil, nil, res.StatusCode, fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	return body, res.Cookies(), res.StatusCode, nil
}
