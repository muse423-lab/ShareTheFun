package httpapi

import (
	"github.com/gin-gonic/gin"

	"sharethefun/server/internal/api"
)

// abortError writes the standard error envelope and stops the handler chain.
func abortError(c *gin.Context, status int, code, message string) {
	c.AbortWithStatusJSON(status, api.ErrorResponse{
		Error: api.ErrorBody{Code: code, Message: message},
	})
}
